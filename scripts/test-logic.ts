/** Offline tests for market rules: npm test */
import assert from "assert";
import { decide, decidePre, linkFinished, linkGame, marketName, planOpen, preName, seedPriceBps, type Snapshot } from "../src/logic";
import { parseLive, parsePostMatch, parseProMatches, type PostMatch } from "../src/feed/opendota";
import { onlyLeagues, parseEvents, sameTeam } from "../src/feed/schedule";
import { parseSteamLive } from "../src/feed/steam";
import { tradesFromTx, board } from "../src/indexer";
import { planKeeper, priceAfterBuy, type PoolView } from "../src/keeper";
import { priceFromReserves } from "@pm-amm/sdk/math";

const O = { checkpointSec: 1200, openFromSec: 180, openUntilSec: 720, closeBufferSec: 60, minDurationSec: 300, requireLeague: true };
let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log("ok -", name); };

t("name fits 64 bytes and keeps format", () => {
  const a = marketName("Team Spirit", "Tundra Esports", 1200);
  assert.equal(a, "Dota: Team Spirit vs Tundra Esports NW lead @20:00?");
  const long = marketName("Extremely Long Tier Two Team Name Gaming", "Another Ridiculously Long Squad Name", 1200);
  assert.ok(Buffer.byteLength(long) <= 64, long);
  assert.ok(long.endsWith("NW lead @20:00?"));
  const cyr = marketName("Команда с очень длинным названием", "Ещё одна команда", 1200);
  assert.ok(Buffer.byteLength(cyr) <= 64, cyr);
});

t("open window and duration", () => {
  assert.equal(planOpen({ gameTimeSec: 100, leagueId: 5 }, O).ok, false);
  assert.equal(planOpen({ gameTimeSec: 800, leagueId: 5 }, O).ok, false);
  assert.equal(planOpen({ gameTimeSec: 300, leagueId: 0 }, O).ok, false);
  const p = planOpen({ gameTimeSec: 300, leagueId: 5 }, O);
  assert.ok(p.ok && p.durationSecs === 1200 - 300 - 60);
  // trading must close before checkpoint in real time, and respect 5-min minimum
  const late = planOpen({ gameTimeSec: 720, leagueId: 5 }, O);
  assert.ok(late.ok && late.durationSecs! >= 300 && 720 + late.durationSecs! < 1200);
});

t("seed price follows the lead and is clamped", () => {
  assert.equal(seedPriceBps(0, 900, 80), 5000);
  const ahead = seedPriceBps(2000, 900, 80);
  assert.ok(ahead > 5000 && ahead < 9000, String(ahead));
  assert.equal(seedPriceBps(-2000, 900, 80), 10000 - ahead);
  assert.equal(seedPriceBps(50000, 900, 80), 9000);
  assert.equal(seedPriceBps(-50000, 900, 80), 1000);
});

const snap = (gt: number, lead: number): Snapshot => ({ gameTimeSec: gt, radiantLead: lead, fetchedAt: 0, raw: { game_time: gt, radiant_lead: lead } });
const P = (o: Partial<PostMatch>): PostMatch => ({
  durationSec: 2100, radiantWin: true, radiantName: null, direName: null, goldAdv: null, totalKills: null,
  parsed: false, firstBlood: null, roshanKills: [], firstTower: null, ...o,
});
const base = { checkpointSec: 1200, liveToleranceSec: 60, secondsSinceClose: 120, giveUpSec: 10800 };

t("resolve from first live snapshot in window", () => {
  const d = decide({ ...base, snapshots: [snap(1150, 900), snap(1230, -300), snap(1210, 1500)], post: null });
  assert.deepEqual([d.kind, (d as any).side, (d as any).source], ["resolve", "yes", "live"]);
});

t("tie resolves NO", () => {
  const d = decide({ ...base, snapshots: [snap(1205, 0)], post: null });
  assert.equal((d as any).side, "no");
});

t("snapshot outside tolerance -> post-match gold adv", () => {
  const adv = Array.from({ length: 35 }, (_, i) => (i === 20 ? -1234 : 500));
  const d = decide({ ...base, snapshots: [snap(1290, 999)], post: P({ durationSec: 2100, radiantWin: true, goldAdv: adv }) });
  assert.deepEqual([d.kind, (d as any).side, (d as any).source], ["resolve", "no", "post_gold_adv"]);
});

t("game ended before checkpoint -> winner", () => {
  const d = decide({ ...base, snapshots: [], post: P({ durationSec: 1100, radiantWin: false, goldAdv: [1, 2] }) });
  assert.deepEqual([(d as any).side, (d as any).source], ["no", "post_winner"]);
});

t("wait, then manual review — never guess", () => {
  assert.equal(decide({ ...base, snapshots: [], post: null }).kind, "wait");
  assert.equal(decide({ ...base, snapshots: [], post: P({ durationSec: 2400, radiantWin: true, goldAdv: null }) }).kind, "wait");
  assert.equal(decide({ ...base, secondsSinceClose: 20000, snapshots: [], post: null }).kind, "manual");
});

t("parse OpenDota /live rows", () => {
  const rows = parseLive([
    { match_id: 8123, league_id: 17000, game_time: 410, radiant_lead: 1500, team_name_radiant: "Spirit", team_name_dire: "Falcons", radiant_score: 5, dire_score: 3 },
    { match_id: 8124, game_time: 100 }, // no radiant_lead -> dropped
  ], 1000);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].matchId, "8123");
  assert.equal(rows[0].radiantLead, 1500);
});

// ---------- pre-match ----------
const match = {
  duration: 2200, radiant_win: false, radiant_score: 31, dire_score: 27,
  radiant_team: { name: "Team Spirit" }, dire_team: { name: "Tundra Esports" },
  radiant_gold_adv: [0, 100, 300],
  objectives: [
    { time: 95, type: "CHAT_MESSAGE_FIRSTBLOOD", player_slot: 130, key: 2 },
    { time: 560, type: "building_kill", key: "npc_dota_goodguys_tower1_bot" },
    { time: 700, type: "building_kill", key: "npc_dota_badguys_tower1_top" },
    { time: 1320, type: "CHAT_MESSAGE_ROSHAN_KILL", team: 3 },
  ],
};

t("parse post-match objectives", () => {
  const p = parsePostMatch(match)!;
  assert.equal(p.parsed, true);
  assert.deepEqual(p.firstBlood, { side: "dire", time: 95 });
  assert.equal(p.firstTower!.lostBy, "radiant");
  assert.equal(p.roshanKills[0].time, 1320);
  assert.equal(p.totalKills, 58);
  assert.equal(p.radiantName, "Team Spirit");
  assert.equal(parsePostMatch({ duration: 10 }), null);
});

const pm = parsePostMatch(match)!;
const pre = { killsLine: 55.5, secondsSinceClose: 600, giveUpSec: 10800 };

t("first blood by team, not side", () => {
  // team A plays Dire in this game, Dire drew first blood -> YES
  assert.equal((decidePre({ ...pre, kind: "fb", sideA: "dire", post: pm }) as any).side, "yes");
  assert.equal((decidePre({ ...pre, kind: "fb", sideA: "radiant", post: pm }) as any).side, "no");
  assert.equal(decidePre({ ...pre, kind: "fb", sideA: null, post: pm }).kind, "wait");
});

t("first tower: team A destroys it", () => {
  // Radiant lost the first tower -> Dire destroyed it
  assert.equal((decidePre({ ...pre, kind: "tower1", sideA: "dire", post: pm }) as any).side, "yes");
  assert.equal((decidePre({ ...pre, kind: "tower1", sideA: "radiant", post: pm }) as any).side, "no");
});

t("roshan before 20:00 and kills line", () => {
  assert.equal((decidePre({ ...pre, kind: "rosh20", sideA: null, post: pm }) as any).side, "no"); // 22:00
  assert.equal((decidePre({ ...pre, kind: "kills", sideA: null, post: pm }) as any).side, "yes"); // 58 > 55.5
  const noRosh = parsePostMatch({ ...match, duration: 1150, objectives: match.objectives.slice(0, 3) })!;
  assert.equal((decidePre({ ...pre, kind: "rosh20", sideA: null, post: noRosh }) as any).side, "no");
});

t("unparsed replay waits, then manual", () => {
  const raw = parsePostMatch({ ...match, objectives: [] })!;
  assert.equal(decidePre({ ...pre, kind: "fb", sideA: "dire", post: raw }).kind, "wait");
  assert.equal(decidePre({ ...pre, kind: "fb", sideA: "dire", post: raw, secondsSinceClose: 20000 }).kind, "manual");
  assert.equal((decidePre({ ...pre, kind: "kills", sideA: null, post: raw }) as any).side, "yes"); // kills don't need parse
});

t("schedule titles and team matching", () => {
  const ev = parseEvents([
    { id: 1, title: "Dota 2: Team Spirit vs Tundra Esports (BO3) - DreamLeague", startTime: "2026-12-03T14:00:00Z" },
    { id: 2, title: "Will BTC hit 200k?", startTime: "2026-12-03T14:00:00Z" },
  ]);
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].teamA, ev[0].teamB, ev[0].bestOf], ["Team Spirit", "Tundra Esports", 3]);
  assert.ok(sameTeam("Team Spirit", "Spirit"));
  assert.ok(sameTeam("Tundra Esports", "Tundra"));
  assert.ok(!sameTeam("Team Liquid", "Team Spirit"));
  const l = linkGame("Team Spirit", "Tundra Esports", [{ matchId: "9", radiantName: "Tundra", direName: "Spirit", gameTimeSec: -30 }], sameTeam);
  assert.deepEqual(l, { matchId: "9", sideA: "dire", gameTimeSec: -30 });
});

t("pre-match names fit 64 bytes", () => {
  for (const k of ["fb", "rosh20", "kills", "tower1"] as const) {
    const nm = preName(k, "Extremely Long Tier Two Team Name Gaming", "Another Ridiculously Long Squad", 50.5);
    assert.ok(Buffer.byteLength(nm) <= 64, nm);
  }
  assert.equal(preName("fb", "Spirit", "Tundra", 50.5), "M1 Spirit v Tundra: First blood Spirit?");
});

t("link pre-match market to first finished map", () => {
  const pm = parseProMatches([
    { match_id: 3, start_time: 10_000 + 4000, radiant_name: "Tundra Esports", dire_name: "Team Spirit" }, // map 2
    { match_id: 2, start_time: 10_000 + 600, radiant_name: "Spirit", dire_name: "Tundra" }, // map 1
    { match_id: 1, start_time: 10_000 - 7200, radiant_name: "Team Spirit", dire_name: "Tundra Esports" }, // older series
    { match_id: 9, start_time: 10_000 + 700, radiant_name: "Liquid", dire_name: "Spirit" },
    { match_id: 8, start_time: 10_000 }, // no names -> dropped
  ]);
  assert.equal(pm.length, 4);
  assert.deepEqual(linkFinished("Team Spirit", "Tundra Esports", 10_000, pm, sameTeam), { matchId: "2", sideA: "radiant", startTime: 10_600 });
  assert.equal(linkFinished("Team Spirit", "OG", 10_000, pm, sameTeam), null);
});


t("league filter keeps only DreamLeague", () => {
  const rows = parseEvents([
    { id: 1, title: "Dota 2: Team Spirit vs Tundra (BO3) - DreamLeague Season 30 Group Stage", startTime: "2026-12-04T12:00:00Z" },
    { id: 2, title: "Dota 2: A vs B (BO3) - BetBoom Streamers Battle Group A", startTime: "2026-12-04T12:00:00Z", eventMetadata: { league: "BetBoom Streamers Battle" } },
    { id: 3, title: "Dota 2: C vs D (BO3)", startTime: "2026-12-04T12:00:00Z", eventMetadata: { league: "DreamLeague" } },
  ]);
  const kept = onlyLeagues(rows, /dreamleague/i).map((r) => r.key);
  if (kept.join(",") !== "pm1,pm3") throw new Error(`got ${kept}`);
});

t("steam live: net-worth lead, draft listed at 0, dedupe", () => {
  const p = (nw: number) => ({ net_worth: nw });
  const g = parseSteamLive({ result: { games: [
    { match_id: 9, league_id: 20635, radiant_team: { team_name: "PARIVISION" }, dire_team: { team_name: "Team Lynx" },
      scoreboard: { duration: 1200.4, radiant: { score: 20, players: [p(10000), p(9000)] }, dire: { score: 15, players: [p(8000), p(7000)] } } },
    { match_id: 9, league_id: 20635, scoreboard: { duration: 900, radiant: { players: [] }, dire: { players: [] } } },
    { match_id: 10, league_id: 20635, scoreboard: { duration: 0 } },
  ] } });
  if (g.length !== 2) throw new Error(`len ${g.length}`);
  if (g.find((x) => x.matchId === "10")?.gameTimeSec !== 0) throw new Error("draft game should be listed at 0");
  if (g[0].radiantLead !== 4000 || g[0].gameTimeSec !== 1200 || g[0].radiantName !== "PARIVISION") throw new Error(JSON.stringify(g[0]));
});

t("keeper: no trade inside band, moves toward fair, respects cap", () => {
  // symmetric pool at 50%: reserves equal, lEff chosen so price is 0.5
  const lEff = 100;
  const pool: PoolView = { ry: 40, rn: 40, lEff, unit: 1, price: priceFromReserves(40, 40, lEff) };
  if (Math.abs(pool.price - 0.5) > 0.01) throw new Error(`base price ${pool.price}`);
  if (planKeeper(pool, 0.52) !== null) throw new Error("traded inside band");
  const up = planKeeper(pool, 0.65)!;
  if (up.side !== "yes" || up.to < 0.6 || up.to > 0.66) throw new Error(`up ${JSON.stringify(up)}`);
  const down = planKeeper(pool, 0.35)!;
  if (down.side !== "no" || down.to > 0.4) throw new Error(`down ${JSON.stringify(down)}`);
  const capped = planKeeper(pool, 0.9, 0.03, 1)!;
  if (capped.usdc !== 1 || priceAfterBuy(pool, "yes", 1) !== capped.to) throw new Error(`cap ${JSON.stringify(capped)}`);
});

t("indexer: buy, sell, claim from token balance deltas; vaults and creator ignored", () => {
  const W = "UserWallet111", A = "Creator111", V = "VaultPda111";
  const mints = { usdc: "USDC", yes: "YES", no: "NO" };
  const bal = (owner: string, mint: string, ui: number) => ({ owner, mint, uiTokenAmount: { uiAmount: ui } });
  const isUser = (o: string) => o !== V;
  const notUsers = new Set([A]);
  const buy = tradesFromTx({ sig: "s1", ts: 1, logs: ["Program log: Instruction: Swap"],
    pre: [bal(W, "USDC", 100), bal(A, "USDC", 0), bal(V, "USDC", 50)],
    post: [bal(W, "USDC", 90), bal(W, "YES", 19.6), bal(A, "USDC", 0.1), bal(V, "USDC", 59.9)] }, "M", mints, notUsers, isUser);
  if (buy.length !== 1 || buy[0].kind !== "buy" || buy[0].side !== "yes" || buy[0].usdc !== -10 || buy[0].yes !== 19.6) throw new Error(JSON.stringify(buy));
  const sell = tradesFromTx({ sig: "s2", ts: 2, logs: ["Program log: Instruction: Swap"],
    pre: [bal(W, "USDC", 90), bal(W, "YES", 19.6)], post: [bal(W, "USDC", 94), bal(W, "YES", 9.6)] }, "M", mints, notUsers, isUser);
  if (sell[0].kind !== "sell" || sell[0].usdc !== 4) throw new Error(JSON.stringify(sell));
  const claim = tradesFromTx({ sig: "s3", ts: 3, logs: ["Program log: Instruction: ClaimWinnings"],
    pre: [bal(W, "USDC", 94), bal(W, "YES", 9.6)], post: [bal(W, "USDC", 103.6), bal(W, "YES", 0)] }, "M", mints, notUsers, isUser);
  if (claim[0].kind !== "claim" || claim[0].usdc !== 9.6) throw new Error(JSON.stringify(claim));
  const lp = tradesFromTx({ sig: "s4", ts: 4, logs: ["Program log: Instruction: DepositLiquidity"], pre: [bal(W, "USDC", 1)], post: [bal(W, "USDC", 0)] }, "M", mints, notUsers, isUser);
  if (lp.length) throw new Error("LP counted as trade");
});

console.log(`\n${n} tests passed`);
