// Data from the GG Live read-only API (same origin, /live-api/*).
export const API = "/live-api/api";

export type Kind = "nw20" | "fb" | "rosh20" | "kills" | "tower1";

export interface Resolution {
  side: "yes" | "no";
  source: string;
  evidence: Record<string, unknown>;
  sha256: string;
  resolve_tx: string;
  memo_tx?: string;
  resolved_at: number;
}

export interface Market {
  key: string;
  kind: Kind;
  match_id: string | null;
  team_a: string | null;
  team_b: string | null;
  team_a_side: "radiant" | "dire" | null;
  scheduled_start: number | null;
  kills_line: number | null;
  market: string;
  name: string;
  radiant: string;
  dire: string;
  checkpoint_sec: number;
  opened_at: number;
  open_game_time_sec: number;
  open_radiant_lead: number;
  initial_price_bps: number;
  trading_closes_at: number;
  status: "open" | "closed" | "resolved" | "manual";
  create_tx: string;
  resolution: Resolution | null;
  note: string | null;
  price?: { yes: number | null };
}

export interface LiveGame {
  matchId: string;
  leagueId: number;
  gameTimeSec: number;
  radiantLead: number;
  radiantName: string;
  direName: string;
  radiantScore: number;
  direScore: number;
  fetchedAt: number;
}

async function get<T>(path: string): Promise<T> {
  const r = await fetch(`${API}${path}`, { cache: "no-store" });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

export const fetchMarkets = () => get<{ cluster: string; markets: Market[] }>("/markets");
export const fetchLive = () => get<{ games: LiveGame[] }>("/live");
export const fetchHistory = (id: string) => get<{ match_id: string; points: { gt: number; lead: number }[] }>(`/history/${id}`);

export const solscanTx = (sig: string) => `https://solscan.io/tx/${sig}?cluster=devnet`;
export const solscanAcc = (a: string) => `https://solscan.io/account/${a}?cluster=devnet`;

/** Current YES price 0..1: live on-chain price if open, else the opening price. */
export function yesPrice(m: Market): number {
  const p = m.price?.yes;
  if (typeof p === "number" && p > 0 && p < 1) return p;
  return m.initial_price_bps / 10_000;
}

export const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
