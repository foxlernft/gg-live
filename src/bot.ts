import path from "path";
import fs from "fs";
/**
 * GG Live Markets bot.
 *  LIVE      "Radiant leads in net worth at 20:00?" — opened early in a live game, closes before 20:00
 *  PRE-MATCH map 1 of scheduled series: first blood, Roshan before 20:00, total kills, first tower —
 *            opened up to GG_PRE_LEAD_SEC before the start, trading closes at the scheduled start
 *  Then: link pre-match markets to the real game by team names, resolve from game data, publish an
 *  on-chain receipt (SPL Memo with sha256 of the evidence), recover seed liquidity, and write
 *  data/<cluster>-journal.json for the app / public stats page.
 *
 * Run:  GG_CLUSTER=devnet npm run bot        (add --once for a single cycle)
 */
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { BN } from "@anchor-lang/core";
import { mapAnchorError } from "@pm-amm/sdk";
import { cfg, loadKeypair } from "./config";
import { makeClient, makeConnection, sendMemo, sha256Hex, txUrl, accountUrl, usdcBalance } from "./chain";
import { fetchLiveGames, fetchPostMatch, fetchProMatches, requestParse, type LiveGame, type PostMatch, type ProMatch } from "./feed/opendota";
import { fetchUpcoming, sameTeam, type Scheduled } from "./feed/schedule";
import { fetchSteamLive } from "./feed/steam";
import { decide, decidePre, linkFinished, linkGame, marketName, planOpen, preName, seedPriceBps, PRE_KINDS, type Decision, type PreKind } from "./logic";
import { load, save, type MarketRec } from "./store";
import { planKeeper, poolView } from "./keeper";

type State = ReturnType<typeof load>;

const now = () => Math.floor(Date.now() / 1000);
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);
const errMsg = (e: unknown) => {
  const m = mapAnchorError(e);
  return m ? `${m.name} (${m.code})` : e instanceof Error ? e.message : String(e);
};

const kp = loadKeypair();
const client = makeClient(kp);
const connection = makeConnection();

let schedule: Scheduled[] = [];
let scheduleAt = 0;

// ---------------- budget ----------------

function budget(state: State) {
  const active = Object.values(state.markets).filter((m) => m.status === "open" || m.status === "closed");
  return {
    openCount: Object.values(state.markets).filter((m) => m.status === "open").length,
    seedLocked: active.reduce((s, m) => s + m.seedUsdc, 0),
  };
}

// Live markets are the product; pre-match must never starve them. Pre-match keeps LIVE_RESERVE
// seeds of balance and open slots free for live games.
const LIVE_RESERVE = 2;
let faucetAt = 0;

async function canSeed(state: State, kind: "live" | "pre" = "live"): Promise<boolean> {
  const b = budget(state);
  const reserve = kind === "pre" ? LIVE_RESERVE : 0;
  if (b.openCount >= cfg.maxOpenMarkets - reserve) return false;
  if (b.seedLocked + cfg.seedUsdc * (1 + reserve) > cfg.maxSeedTotalUsdc) {
    if (kind === "live") log("seed budget reached");
    return false;
  }
  let bal = await usdcBalance(client, kp.publicKey);
  const need = cfg.seedUsdc * (1 + reserve);
  if (bal < need && cfg.cluster === "devnet" && now() - faucetAt > 3600) {
    faucetAt = now();
    try {
      const r = await fetch("https://pm-amm-devnet.vercel.app/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: kp.publicKey.toBase58() }),
      });
      log(`auto-faucet: HTTP ${r.status}`);
      await new Promise((res) => setTimeout(res, 4000));
      bal = await usdcBalance(client, kp.publicKey);
    } catch (e) {
      log(`auto-faucet error: ${errMsg(e)}`);
    }
  }
  if (bal < need) {
    if (kind === "live") log(`USDC balance ${bal} < ${need} needed; top up (devnet: npm run faucet)`);
    return false;
  }
  return true;
}

async function create(name: string, durationSecs: number, initialPriceBps: number) {
  const r = await client.send.createMarket({ name, durationSecs, initialPriceBps, depositUsdc: cfg.seedUsdc });
  const acc = await client.fetchMarket(new PublicKey(r.marketPda));
  return { ...r, endTs: acc ? Number(acc.endTs.toString()) : now() + durationSecs };
}

// ---------------- open ----------------

async function openLive(state: State, games: LiveGame[]) {
  for (const g of games) {
    const key = `${g.matchId}:nw20`;
    if (state.markets[key]) continue;
    const plan = planOpen(g, cfg);
    if (!plan.ok || !plan.durationSecs) continue;
    if (g.radiantLead === 0) continue; // OpenDota reports 0 until gold data arrives: wait for a real lead
    if (!(await canSeed(state))) return;

    const name = marketName(g.radiantName, g.direName, cfg.checkpointSec);
    const initialPriceBps = seedPriceBps(g.radiantLead, cfg.checkpointSec - g.gameTimeSec, cfg.sigmaGold);
    try {
      const r = await create(name, plan.durationSecs, initialPriceBps);
      state.markets[key] = {
        key, kind: "nw20", matchId: g.matchId, leagueId: g.leagueId, marketPda: r.marketPda, marketId: r.marketId,
        name, radiant: g.radiantName, dire: g.direName, checkpointSec: cfg.checkpointSec, openedAt: now(),
        openGameTimeSec: g.gameTimeSec, openRadiantLead: g.radiantLead, initialPriceBps, endTs: r.endTs,
        seedUsdc: cfg.seedUsdc, createSig: r.signature, status: "open", snapshots: [],
      };
      save(state);
      log(`OPENED live ${name} | yes=${(initialPriceBps / 100).toFixed(1)}% | closes in ${plan.durationSecs}s  ${accountUrl(r.marketPda)}`);
    } catch (e) {
      log(`create failed (${key}): ${errMsg(e)}`);
    }
  }
}

async function refreshSchedule() {
  if (!cfg.preEnabled || now() - scheduleAt < cfg.schedulePollSec) return;
  try {
    schedule = await fetchUpcoming(cfg.leagueNameRe);
    scheduleAt = now();
    log(`schedule: ${schedule.length} upcoming series (${cfg.leagueNameRe.source})`);
  } catch (e) {
    log(`schedule error: ${errMsg(e)}`);
    scheduleAt = now() - cfg.schedulePollSec + 120; // retry in 2 min
  }
}

async function openPre(state: State) {
  if (!cfg.preEnabled) return;
  for (const s of schedule) {
    const durationSecs = s.startTs - now() - cfg.closeBufferSec;
    if (durationSecs < cfg.minDurationSec || s.startTs - now() > cfg.preOpenLeadSec) continue;
    for (const kind of PRE_KINDS) {
      const key = `${s.key}:${kind}`;
      if (state.markets[key]) continue;
      if (!(await canSeed(state, "pre"))) return;
      const name = preName(kind, s.teamA, s.teamB, cfg.preKillsLine);
      const initialPriceBps = cfg.prePriceBps[kind] ?? 5000;
      try {
        const r = await create(name, durationSecs, initialPriceBps);
        state.markets[key] = {
          key, kind, matchId: "", eventKey: s.key, teamA: s.teamA, teamB: s.teamB, scheduledStart: s.startTs,
          killsLine: kind === "kills" ? cfg.preKillsLine : undefined,
          leagueId: 0, marketPda: r.marketPda, marketId: r.marketId, name, radiant: s.teamA, dire: s.teamB,
          checkpointSec: 0, openedAt: now(), openGameTimeSec: 0, openRadiantLead: 0, initialPriceBps,
          endTs: r.endTs, seedUsdc: cfg.seedUsdc, createSig: r.signature, status: "open", snapshots: [],
        };
        save(state);
        log(`OPENED pre ${name} | yes=${initialPriceBps / 100}% | closes ${new Date(r.endTs * 1000).toISOString()}  ${accountUrl(r.marketPda)}`);
      } catch (e) {
        log(`create failed (${key}): ${errMsg(e)}`);
      }
    }
  }
}

// ---------------- track ----------------

let pro: ProMatch[] = [];
let proAt = 0;
async function refreshPro(state: State) {
  const waiting = Object.values(state.markets).some((m) => m.kind !== "nw20" && !m.matchId && (m.status === "closed" || m.status === "open"));
  if (!waiting || now() - proAt < 300) return;
  proAt = now();
  try {
    pro = await fetchProMatches();
  } catch (e) {
    log(`proMatches error: ${errMsg(e)}`);
  }
}

/** Link pre-match markets to the first finished map of their series (robust: /live often has no team names). */
function linkFromPro(state: State) {
  let changed = false;
  for (const m of Object.values(state.markets)) {
    if (m.kind === "nw20" || m.matchId || !m.teamA || !m.teamB || !m.scheduledStart) continue;
    if (m.status === "resolved" || m.status === "manual" || m.status === "void") continue;
    const l = linkFinished(m.teamA, m.teamB, m.scheduledStart, pro, sameTeam);
    if (!l) continue;
    m.matchId = l.matchId;
    m.sideA = l.sideA;
    m.linkedAt = now();
    m.linkedGameTimeSec = 0;
    // the map started while trading was still open -> outcome may have leaked
    if (l.startTime < m.endTs - 30) m.note = `map started at ${new Date(l.startTime * 1000).toISOString()} before trading closed — manual review`;
    changed = true;
    log(`LINKED (proMatches) ${m.name} -> match ${l.matchId}, ${m.teamA} = ${l.sideA}`);
  }
  if (changed) save(state);
}

function track(state: State, games: LiveGame[]) {
  const byId = new Map(games.map((g) => [g.matchId, g]));
  let changed = false;
  for (const m of Object.values(state.markets)) {
    if (m.status === "resolved" || m.status === "manual" || m.status === "void") continue;

    // pre-match: link to the first live game of these two teams seen after the market opened
    // (only within 75 min of the scheduled start, so a restarted bot never links map 2 by mistake)
    if (m.kind !== "nw20" && !m.matchId && m.teamA && m.teamB && now() < (m.scheduledStart ?? 0) + 4500) {
      const l = linkGame(m.teamA, m.teamB, games, sameTeam);
      if (l) {
        m.matchId = l.matchId;
        m.sideA = l.sideA;
        m.linkedAt = now();
        m.linkedGameTimeSec = l.gameTimeSec;
        // game already running while trading was still open -> outcome may have leaked: never auto-resolve
        if (l.gameTimeSec > 0 && now() < m.endTs) {
          m.note = `game started (t=${l.gameTimeSec}s) before trading closed — manual review`;
        }
        changed = true;
        log(`LINKED ${m.name} -> match ${l.matchId}, ${m.teamA} = ${l.sideA}`);
      }
    }

    // live: keep snapshots near the checkpoint
    if (m.kind === "nw20") {
      const g = byId.get(m.matchId);
      if (!g || g.gameTimeSec < m.checkpointSec - 120) continue;
      const last = m.snapshots[m.snapshots.length - 1];
      if (last && last.gameTimeSec === g.gameTimeSec) continue;
      m.snapshots.push({ gameTimeSec: g.gameTimeSec, radiantLead: g.radiantLead, fetchedAt: g.fetchedAt, raw: g.raw });
      if (m.snapshots.length > 40) m.snapshots.shift();
      changed = true;
    }
  }
  if (changed) save(state);
}

// ---------------- resolve ----------------

async function postFor(m: MarketRec): Promise<PostMatch | null> {
  if (!m.matchId) return null;
  if (m.lastPostCheck && now() - m.lastPostCheck < 300) return null;
  m.lastPostCheck = now();
  return fetchPostMatch(m.matchId);
}

async function decideFor(m: MarketRec): Promise<Decision> {
  const since = now() - Math.max(m.endTs, m.retryFrom ?? 0);
  if (m.kind === "nw20") {
    const needPost = !m.snapshots.some((s) => s.gameTimeSec >= m.checkpointSec);
    const post = needPost ? await postFor(m) : null;
    return decide({ checkpointSec: m.checkpointSec, liveToleranceSec: cfg.liveToleranceSec, snapshots: m.snapshots, post, secondsSinceClose: since, giveUpSec: cfg.resolveGiveUpSec });
  }
  if (m.note) return { kind: "manual", reason: m.note };
  if (!m.matchId) {
    return since > 12 * 3600 ? { kind: "manual", reason: "series never found in pro matches" } : { kind: "wait", reason: "not linked yet" };
  }
  const post = await postFor(m);
  return decidePre({ kind: m.kind as PreKind, sideA: m.sideA ?? null, killsLine: m.killsLine ?? cfg.preKillsLine, post, secondsSinceClose: since, giveUpSec: cfg.resolveGiveUpSec });
}

function ruleText(m: MarketRec): string {
  switch (m.kind) {
    case "nw20": return `YES if Radiant net-worth lead > 0 at ${m.checkpointSec}s game time; if the game ends earlier, YES if Radiant won`;
    case "fb": return `Map 1: YES if ${m.teamA} draws first blood`;
    case "rosh20": return "Map 1: YES if Roshan is killed before 20:00 game time";
    case "kills": return `Map 1: YES if total kills > ${m.killsLine}`;
    case "tower1": return `Map 1: YES if ${m.teamA} destroys the first tower`;
  }
}

async function resolveAll(state: State) {
  for (const m of Object.values(state.markets)) {
    if (m.status === "resolved" || m.status === "manual" || m.status === "void") continue;
    if (now() < m.endTs) continue;
    if (m.status === "open") {
      m.status = "closed";
      save(state);
      log(`CLOSED trading: ${m.name}`);
    }
    const d = await decideFor(m);
    if (d.kind === "wait") continue;
    if (d.kind === "manual") {
      m.status = "manual";
      m.note = d.reason;
      save(state);
      log(`MANUAL REVIEW: ${m.name} — ${d.reason}`);
      continue;
    }
    const evidence = { v: 1, rule: ruleText(m), market: m.marketPda, match_id: m.matchId, source: d.source, data: d.evidence };
    const hash = sha256Hex(JSON.stringify(evidence));
    await withdrawBeforeResolve(m);
    save(state);
    try {
      const resolveSig = await client.send.resolveMarket(new PublicKey(m.marketPda), d.side);
      m.resolution = { side: d.side, source: d.source, evidence, sha256: hash, resolveSig, resolvedAt: now() };
      m.status = "resolved";
      save(state);
      log(`RESOLVED ${m.name} -> ${d.side.toUpperCase()} (${d.source})  ${txUrl(resolveSig)}`);
      try {
        m.resolution.memoSig = await sendMemo(client, `gg-live v1|${m.kind}|match=${m.matchId}|market=${m.marketPda}|side=${d.side}|sha256=${hash}`);
        save(state);
      } catch (e) {
        log(`  memo failed: ${errMsg(e)}`);
      }
      await recoverSeed(m);
      save(state);
    } catch (e) {
      log(`resolve failed for ${m.name}: ${errMsg(e)}`);
    }
  }
}

/**
 * LP exit, in the order the pm-AMM program allows:
 *  before resolution: withdraw_liquidity (fails with MarketAlreadyResolved afterwards) -> YES+NO tokens,
 *                     redeem_pair on the matched amount -> USDC;
 *  after resolution:  claim_lp_residuals (allowed any time) -> claim_winnings for the winning side.
 */
async function tokenBal(mint: PublicKey): Promise<bigint> {
  try {
    const a = await connection.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, kp.publicKey));
    return BigInt(a.value.amount);
  } catch {
    return 0n;
  }
}
async function withdrawBeforeResolve(m: MarketRec) {
  const market = new PublicKey(m.marketPda);
  m.lp = m.lp || {};
  try {
    const pos = await client.fetchLpPosition(market, kp.publicKey);
    const shares = pos ? new BN(pos.shares.toString()) : new BN(0);
    if (shares.gtn(0)) m.lp.withdrawSig = await client.send.withdrawLiquidity(market, shares);
  } catch (e) {
    m.lp.error = `withdraw: ${errMsg(e)}`;
  }
  try {
    const pair = [await tokenBal(client.yesMint(market)), await tokenBal(client.noMint(market))].reduce((a, b) => (a < b ? a : b));
    if (pair > 0n) m.lp.redeemSig = await client.send.redeemPair(market, new BN(pair.toString()));
  } catch (e) {
    m.lp.error = `${m.lp.error ?? ""} redeem: ${errMsg(e)}`.trim();
  }
}
async function recoverSeed(m: MarketRec) {
  const market = new PublicKey(m.marketPda);
  m.lp = m.lp || {};
  try {
    m.lp.residualSig = await client.send.claimLpResiduals(market);
  } catch {
    /* nothing pending is normal */
  }
  try {
    m.lp.claimSig = await client.send.claimWinnings(market);
  } catch (e) {
    m.lp.error = `${m.lp.error ?? ""} claim: ${errMsg(e)}`.trim();
  }
}

// ---------------- loop ----------------

// OpenDota's free tier is ~2,000 calls/day. Poll /live every pollSec only while a pro series is
// scheduled or a live market is open; otherwise every 5 min. The API reads our snapshot file
// instead of calling OpenDota itself, so the app costs zero extra calls.
const liveFile = path.join(cfg.dataDir, `${cfg.cluster}-live.json`);
let liveAt = 0;
let lastSrc = "";
let backoffUntil = 0; // after HTTP 429 every extra call is wasted (and may still count against the quota)
let lastGames: LiveGame[] = [];
function hotWindow(state: State): boolean {
  const t = now();
  if (schedule.some((s) => t > s.startTs - 900 && t < s.startTs + 5 * 3600)) return true;
  if (Object.values(state.markets).some((m) => m.kind !== "nw20" && m.status === "closed" && !m.matchId)) return true;
  return Object.values(state.markets).some((m) => m.kind === "nw20" && m.status === "open") || lastGames.some((g) => g.leagueId > 0);
}

async function cycle() {
  const state = load();
  let games: LiveGame[] = lastGames;
  // Steam has no practical quota: poll every cycle. OpenDota (fallback): only in the hot window.
  const every = cfg.steamKey || hotWindow(state) ? cfg.pollSec : 300;
  if (now() - liveAt >= every - 2) {
    let all: LiveGame[] | null = null;
    let src = "steam";
    if (cfg.steamKey) {
      try {
        all = await fetchSteamLive(cfg.steamKey, cfg.leagueIds.includes("all") ? [] : cfg.leagueIds);
      } catch (e) {
        log(`steam live error: ${errMsg(e)} — falling back to OpenDota`);
      }
    }
    if (!all && now() >= backoffUntil) {
      src = "opendota";
      try {
        all = await fetchLiveGames();
      } catch (e) {
        const msg = errMsg(e);
        if (/\b429\b/.test(msg)) {
          backoffUntil = now() + 900;
          log(`live feed: OpenDota rate limit (429), pausing OpenDota 15 min`);
        } else log(`live feed error: ${msg}`);
      }
    }
    if (all) {
      games = lastGames = cfg.leagueIds.includes("all") ? all.filter((g) => g.leagueId > 0) : all.filter((g) => cfg.leagueIds.includes(String(g.leagueId)));
      liveAt = now();
      if (games.length && src !== lastSrc) log(`live source: ${src}, ${games.length} game(s)`);
      lastSrc = src;
      fs.writeFileSync(liveFile + ".tmp", JSON.stringify({ at: liveAt, source: src, games }));
      fs.renameSync(liveFile + ".tmp", liveFile);
    }
  }
  await refreshSchedule();
  track(state, games);
  await refreshPro(state);
  linkFromPro(state);
  await resolveAll(state);
  await openLive(state, games);
  await keep(state, games);
  await openPre(state);
  await triageManual(state);
}

/** Move each open live market toward its fair value from the current net-worth lead. */
async function keep(state: State, games: LiveGame[]) {
  if (!cfg.keeper) return;
  const byId = new Map(games.map((g) => [g.matchId, g]));
  for (const m of Object.values(state.markets)) {
    if (m.kind !== "nw20" || m.status !== "open") continue;
    const g = byId.get(m.matchId);
    if (!g || now() > m.endTs - 20 || g.gameTimeSec >= m.checkpointSec) continue;
    const k = (m.keeper ??= { spentUsdc: 0, trades: 0 });
    const budgetLeft = cfg.keeperMarketUsdc - k.spentUsdc;
    if (budgetLeft < 0.5) continue;
    try {
      const pda = new PublicKey(m.marketPda);
      const acc = await client.fetchMarket(pda);
      if (!acc) continue;
      const pool = poolView(acc, now());
      const target = seedPriceBps(g.radiantLead, m.checkpointSec - g.gameTimeSec, cfg.sigmaGold) / 10_000;
      const step = planKeeper(pool, target, cfg.keeperBand, Math.min(cfg.keeperStepUsdc, budgetLeft));
      if (!step) continue;
      if ((await usdcBalance(client, kp.publicKey)) < step.usdc + 1) continue;
      const est = Math.max(0, (step.side === "yes" ? 1 / Math.max(step.to, 0.01) : 1 / Math.max(1 - step.to, 0.01)) * step.usdc * 0.98);
      const minOut = Math.max(1, Math.floor(est * 0.85 * 1e6)); // generous: the off-chain estimate drifts a few %
      const sig = await client.send.swap(pda, step.side === "yes" ? "usdcToYes" : "usdcToNo", Math.round(step.usdc * 1e6), minOut);
      k.spentUsdc = Math.round((k.spentUsdc + step.usdc) * 100) / 100;
      k.trades++;
      k.lastAt = now();
      k.lastSig = sig;
      save(state);
      log(`KEEPER ${m.name} | t=${g.gameTimeSec}s lead=${g.radiantLead} | ${(step.from * 100).toFixed(1)}% -> fair ${(step.target * 100).toFixed(1)}% | buy ${step.side.toUpperCase()} $${step.usdc}  ${txUrl(sig)}`);
    } catch (e) {
      log(`keeper ${m.name}: ${errMsg(e)}`);
    }
  }
}

// Manual-review triage (v0.8):
//  - never played / played while still tradable -> void (cannot be settled fairly; shown as such)
//  - waiting on data (no snapshot, unparsed replay, match not found yet) -> one more 24 h window,
//    with a replay parse requested from OpenDota (works with an API key)
const VOID_NOTES = [/series never found in pro matches/i, /before trading closed/i, /series never seen live/i];
const RETRY_NOTES = [/no live snapshot near checkpoint/i, /not finished \/ not found/i, /parsed post-match/i];
async function triageManual(state: State) {
  let changed = 0;
  for (const m of Object.values(state.markets)) {
    if (m.status !== "manual" || !m.note) continue;
    if (VOID_NOTES.some((r) => r.test(m.note!))) {
      m.status = "void";
      m.note = `void: ${m.note}`;
      changed++;
      log(`VOID ${m.name} — ${m.note}`);
    } else if (RETRY_NOTES.some((r) => r.test(m.note!)) && !m.retryFrom && m.matchId) {
      const ok = await requestParse(m.matchId).catch(() => false);
      m.retryFrom = now() + 21 * 3600; // give-up clock restarts: 3 h + 21 h = 24 h more
      m.status = "closed";
      m.note = undefined;
      changed++;
      log(`RETRY ${m.name} — replay parse ${ok ? "requested" : "request failed"}, 24 h more`);
    }
  }
  if (changed) save(state);
}

/** One-time: markets that gave up before proMatches linking existed get another chance. */
function migrate() {
  const state = load();
  let n = 0;
  for (const m of Object.values(state.markets)) {
    if (m.status === "manual" && m.note === "series never seen live") {
      m.status = "closed";
      m.note = undefined;
      n++;
    }
  }
  if (n) {
    save(state);
    log(`migrate: ${n} pre-match markets back to 'closed' for proMatches linking`);
  }
}

async function main() {
  migrate();
  log(`GG live markets bot | cluster=${cfg.cluster} | authority=${kp.publicKey.toBase58()} | rpc=${cfg.rpc}`);
  log(`live: checkpoint=${cfg.checkpointSec}s window=${cfg.openFromSec}-${cfg.openUntilSec}s | pre: ${cfg.preEnabled ? `on, lead ${cfg.preOpenLeadSec}s` : "off"} | seed=${cfg.seedUsdc} USDC`);
  const once = process.argv.includes("--once");
  for (;;) {
    try {
      await cycle();
    } catch (e) {
      log(`cycle error: ${errMsg(e)}`);
    }
    if (once) break;
    await new Promise((r) => setTimeout(r, Math.max(15, cfg.pollSec) * 1000));
  }
}

main();
