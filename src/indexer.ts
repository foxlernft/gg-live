/**
 * On-chain trade indexer: users, trades, volume and P&L straight from the pm-AMM transactions
 * of every market in the journal — no off-chain bookkeeping to trust. Anyone can recompute it
 * from the signatures it stores.
 *
 * For each market PDA: new signatures → parsed transaction → per-owner token balance deltas
 * (USDC, YES, NO). Owners that are the market creator, the protocol DAO or off-curve PDAs (vaults)
 * are not users. A user buy = USDC down + outcome tokens up; sell = the reverse; claim = USDC up
 * after resolution.
 */
import fs from "fs";
import path from "path";
import { Connection, PublicKey } from "@solana/web3.js";
import type { PmAmmClient } from "@pm-amm/sdk";
import { cfg } from "./config";

const PROTOCOL_DAO = "4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph";
const FEE = 0.02;
// our own test wallets (smoke / tx-e2e) — kept out of user metrics
const EXCLUDE = (process.env.GG_INDEX_EXCLUDE || "").split(",").map((x) => x.trim()).filter(Boolean);

export interface Trade {
  sig: string;
  ts: number;
  market: string;
  wallet: string;
  kind: "buy" | "sell" | "claim";
  side: "yes" | "no" | null;
  usdc: number; // signed USDC delta for the user (− spent, + received)
  yes: number; // signed token deltas
  no: number;
}

interface MarketIdx {
  authority?: string;
  yesMint?: string;
  noMint?: string;
  lastSig?: string; // newest signature already indexed
  done?: boolean; // resolved long ago and fully indexed
}

interface IdxFile {
  markets: Record<string, MarketIdx>;
  trades: Trade[];
  names: Record<string, string>; // wallet -> display name (Telegram handle from the app)
}

const file = path.join(cfg.dataDir, `${cfg.cluster}-trades.json`);

export function loadIdx(): IdxFile {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    return { markets: j.markets ?? {}, trades: j.trades ?? [], names: j.names ?? {} };
  } catch {
    return { markets: {}, trades: [], names: {} };
  }
}
function saveIdx(x: IdxFile) {
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  fs.writeFileSync(file + ".tmp", JSON.stringify(x));
  fs.renameSync(file + ".tmp", file);
}

export function setName(wallet: string, name: unknown) {
  const n = String(name ?? "").replace(/[^\p{L}\p{N}_@.\- ]/gu, "").trim().slice(0, 32);
  if (!n) return;
  const x = loadIdx();
  if (x.names[wallet] === n) return;
  x.names[wallet] = n;
  saveIdx(x);
}

/** Classify one parsed transaction into user trades. Pure: exported for tests. */
export function tradesFromTx(
  tx: { sig: string; ts: number; pre: any[]; post: any[]; logs?: string[] },
  market: string,
  mints: { usdc: string; yes: string; no: string },
  notUsers: Set<string>,
  isUser: (owner: string) => boolean,
): Trade[] {
  const d = new Map<string, { usdc: number; yes: number; no: number }>();
  const add = (b: any, sign: number) => {
    const owner: string | undefined = b?.owner;
    if (!owner || notUsers.has(owner) || !isUser(owner)) return;
    const amt = Number(b.uiTokenAmount?.uiAmount ?? 0) * sign;
    const r = d.get(owner) ?? { usdc: 0, yes: 0, no: 0 };
    if (b.mint === mints.usdc) r.usdc += amt;
    else if (b.mint === mints.yes) r.yes += amt;
    else if (b.mint === mints.no) r.no += amt;
    else return;
    d.set(owner, r);
  };
  for (const b of tx.pre) add(b, -1);
  for (const b of tx.post) add(b, +1);
  const logs = (tx.logs ?? []).join("\n");
  const op = /Instruction: ClaimWinnings/i.test(logs) ? "claim" : /Instruction: Swap/i.test(logs) ? "swap" : logs ? "other" : "swap";
  if (op === "other") return []; // liquidity deposits/withdrawals, market creation, resolution
  const out: Trade[] = [];
  for (const [wallet, r] of d) {
    const round = (v: number) => Math.round(v * 1e6) / 1e6;
    const usdc = round(r.usdc), yes = round(r.yes), no = round(r.no);
    if (Math.abs(usdc) < 1e-6 && Math.abs(yes) < 1e-6 && Math.abs(no) < 1e-6) continue;
    let kind: Trade["kind"];
    let side: Trade["side"] = Math.abs(yes) >= Math.abs(no) ? (yes !== 0 ? "yes" : null) : "no";
    if (op === "claim") {
      if (usdc <= 0) continue;
      kind = "claim";
      side = null;
    } else if (usdc < 0) kind = "buy";
    else if (usdc > 0) kind = "sell";
    else continue;
    out.push({ sig: tx.sig, ts: tx.ts, market, wallet, kind, side, usdc, yes, no });
  }
  return out;
}

let running = false;
/** Index new transactions of every market in the journal. Safe to call often; one run at a time. */
export async function indexOnce(conn: Connection, client: PmAmmClient, journal: { market: string; status: string; resolved_at?: number }[]) {
  if (running) return;
  running = true;
  try {
    const x = loadIdx();
    const known = new Set(x.trades.map((t) => t.sig + t.wallet));
    for (const jm of journal) {
      const mi = (x.markets[jm.market] ??= {});
      if (mi.done) continue;
      const pda = new PublicKey(jm.market);
      if (!mi.authority) {
        const acc = await client.fetchMarket(pda).catch(() => null);
        if (!acc) continue;
        mi.authority = acc.authority.toBase58();
        mi.yesMint = client.yesMint(pda).toBase58();
        mi.noMint = client.noMint(pda).toBase58();
      }
      // newest first; stop at the last one we already have
      const sigs = await conn.getSignaturesForAddress(pda, { until: mi.lastSig, limit: 200 }, "confirmed");
      const fresh = sigs.filter((s) => !s.err).reverse();
      for (const s of fresh) {
        const tx = await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
        if (!tx?.meta) continue;
        const notUsers = new Set([mi.authority!, PROTOCOL_DAO, jm.market, ...EXCLUDE]);
        const ts = tx.blockTime ?? s.blockTime ?? Math.floor(Date.now() / 1000);
        for (const t of tradesFromTx(
          { sig: s.signature, ts, pre: tx.meta.preTokenBalances ?? [], post: tx.meta.postTokenBalances ?? [], logs: tx.meta.logMessages ?? [] },
          jm.market,
          { usdc: cfg.usdcMint.toBase58(), yes: mi.yesMint!, no: mi.noMint! },
          notUsers,
          (o) => PublicKey.isOnCurve(new PublicKey(o).toBytes()),
        )) {
          if (known.has(t.sig + t.wallet)) continue;
          known.add(t.sig + t.wallet);
          x.trades.push(t);
        }
      }
      if (sigs.length) mi.lastSig = sigs[0].signature;
      if (jm.status === "resolved" && (jm.resolved_at ?? 0) < Date.now() / 1000 - 6 * 3600) mi.done = true;
      saveIdx(x);
    }
  } finally {
    running = false;
  }
}

export interface Board {
  users: number;
  trades: number;
  volumeUsdc: number;
  feesUsdc: number;
  markets: number;
  since: number | null;
  leaders: { wallet: string; name: string | null; pnl: number; volume: number; trades: number; markets: number }[];
}

/**
 * Leaderboard + totals. P&L = USDC in/out + value of what is still held:
 * open markets at the pool price, resolved markets at 1 per winning token, closed-unresolved at cost.
 */
export function board(prices: Map<string, number | null>, journal: { market: string; status: string; resolution?: { side: "yes" | "no" } | null }[]): Board {
  const x = loadIdx();
  const jm = new Map(journal.map((m) => [m.market, m]));
  const per = new Map<string, { usdc: number; volume: number; trades: number; pos: Map<string, { yes: number; no: number; cost: number }> }>();
  let volume = 0;
  let trades = 0;
  for (const t of x.trades) {
    const w = per.get(t.wallet) ?? { usdc: 0, volume: 0, trades: 0, pos: new Map() };
    w.usdc += t.usdc;
    const p = w.pos.get(t.market) ?? { yes: 0, no: 0, cost: 0 };
    p.yes += t.yes;
    p.no += t.no;
    p.cost -= t.usdc;
    w.pos.set(t.market, p);
    if (t.kind !== "claim") {
      w.volume += Math.abs(t.usdc);
      w.trades++;
      volume += Math.abs(t.usdc);
      trades++;
    }
    per.set(t.wallet, w);
  }
  const leaders = [...per.entries()].map(([wallet, w]) => {
    let held = 0;
    for (const [mk, p] of w.pos) {
      const m = jm.get(mk);
      if (m?.resolution?.side) held += m.resolution.side === "yes" ? Math.max(0, p.yes) : Math.max(0, p.no);
      else if (m?.status === "open" && prices.get(mk) != null) held += Math.max(0, p.yes) * prices.get(mk)! + Math.max(0, p.no) * (1 - prices.get(mk)!);
      else held += Math.max(0, p.cost);
    }
    return { wallet, name: x.names[wallet] ?? null, pnl: Math.round((w.usdc + held) * 100) / 100, volume: Math.round(w.volume * 100) / 100, trades: w.trades, markets: w.pos.size };
  });
  leaders.sort((a, b) => b.pnl - a.pnl || b.volume - a.volume);
  return {
    users: per.size,
    trades,
    volumeUsdc: Math.round(volume * 100) / 100,
    feesUsdc: Math.round(volume * FEE * 100) / 100,
    markets: new Set(x.trades.map((t) => t.market)).size,
    since: x.trades.length ? Math.min(...x.trades.map((t) => t.ts)) : null,
    leaders,
  };
}
