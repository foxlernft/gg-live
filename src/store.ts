import fs from "fs";
import path from "path";
import { cfg, ensureDir } from "./config";
import type { Snapshot } from "./logic";

export type Status = "open" | "closed" | "resolved" | "manual" | "void"; // void: cannot be settled fairly (never played, or played while still tradable)

export type Kind = "nw20" | "fb" | "rosh20" | "kills" | "tower1";

export interface MarketRec {
  key: string; // "<matchId>:nw20" or "<eventKey>:<kind>"
  kind: Kind;
  matchId: string; // "" until a pre-match market is linked to the live game
  // pre-match only
  eventKey?: string;
  teamA?: string;
  teamB?: string;
  scheduledStart?: number;
  sideA?: "radiant" | "dire";
  killsLine?: number;
  linkedAt?: number;
  linkedGameTimeSec?: number;
  leagueId: number;
  marketPda: string;
  marketId: number;
  name: string;
  radiant: string;
  dire: string;
  checkpointSec: number;
  openedAt: number; // unix sec
  openGameTimeSec: number;
  openRadiantLead: number;
  initialPriceBps: number;
  endTs: number; // unix sec, trading closes
  seedUsdc: number;
  createSig: string;
  status: Status;
  snapshots: Snapshot[];
  lastPostCheck?: number;
  resolution?: {
    side: "yes" | "no";
    source: string;
    evidence: Record<string, unknown>;
    sha256: string;
    resolveSig: string;
    memoSig?: string;
    resolvedAt: number;
  };
  lp?: { withdrawSig?: string; redeemSig?: string; claimSig?: string; residualSig?: string; error?: string; recoveredAt?: number };
  note?: string;
  retryFrom?: number; // manual market given another settlement window from this time
  keeper?: { spentUsdc: number; trades: number; lastAt?: number; lastSig?: string };
}

interface State {
  cluster: string;
  markets: Record<string, MarketRec>; // key = MarketRec.key
}

const file = () => path.join(cfg.dataDir, `${cfg.cluster}-markets.json`);

export function load(): State {
  ensureDir(cfg.dataDir);
  if (!fs.existsSync(file())) return { cluster: cfg.cluster, markets: {} };
  return JSON.parse(fs.readFileSync(file(), "utf8"));
}

export function save(s: State) {
  ensureDir(cfg.dataDir);
  const tmp = file() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, file());
  writePublicJournal(s);
}

/** Public, terminal-friendly journal (no keys, no internals): data/<cluster>-journal.json */
function writePublicJournal(s: State) {
  const rows = Object.values(s.markets)
    .sort((a, b) => b.openedAt - a.openedAt)
    .map((m) => ({
      key: m.key,
      kind: m.kind,
      match_id: m.matchId || null,
      team_a: m.teamA ?? null,
      team_b: m.teamB ?? null,
      team_a_side: m.sideA ?? null,
      scheduled_start: m.scheduledStart ?? null,
      kills_line: m.killsLine ?? null,
      market: m.marketPda,
      name: m.name,
      radiant: m.radiant,
      dire: m.dire,
      checkpoint_sec: m.checkpointSec,
      opened_at: m.openedAt,
      open_game_time_sec: m.openGameTimeSec,
      open_radiant_lead: m.openRadiantLead,
      initial_price_bps: m.initialPriceBps,
      trading_closes_at: m.endTs,
      status: m.status,
      create_tx: m.createSig,
      resolution: m.resolution
        ? {
            side: m.resolution.side,
            source: m.resolution.source,
            evidence: m.resolution.evidence,
            sha256: m.resolution.sha256,
            resolve_tx: m.resolution.resolveSig,
            memo_tx: m.resolution.memoSig,
            resolved_at: m.resolution.resolvedAt,
          }
        : null,
      note: m.note ?? null,
    }));
  const out = path.join(cfg.dataDir, `${cfg.cluster}-journal.json`);
  fs.writeFileSync(out, JSON.stringify({ cluster: cfg.cluster, updated_at: Math.floor(Date.now() / 1000), markets: rows }, null, 2));
}
