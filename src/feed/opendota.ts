/**
 * Game-data feed. Default source: OpenDota public API.
 *   GET /api/live           -> live pro games with game_time and radiant_lead (net worth)
 *   GET /api/matches/{id}   -> after the game: result, per-minute gold advantage, objectives
 *
 * The bot only depends on the shapes below, so the terminal's own Valve/KashRock feed can be
 * plugged in later by implementing the same functions.
 */
import { cfg } from "../config";

export interface LiveGame {
  matchId: string;
  leagueId: number;
  gameTimeSec: number;
  radiantLead: number; // net worth: >0 Radiant ahead, <0 Dire ahead
  radiantName: string;
  direName: string;
  radiantScore: number;
  direScore: number;
  fetchedAt: number; // unix sec when we fetched it
  raw: Record<string, unknown>; // exact source fields, hashed into the resolution receipt
}

const BASE = "https://api.opendota.com/api";

async function getJson(url: string): Promise<any> {
  const u = cfg.opendotaKey ? `${url}${url.includes("?") ? "&" : "?"}api_key=${cfg.opendotaKey}` : url;
  const res = await fetch(u, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`OpenDota ${res.status} for ${url}`);
  return res.json();
}

export function parseLive(rows: any[], now = Math.floor(Date.now() / 1000)): LiveGame[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r) => r && r.match_id && typeof r.game_time === "number" && typeof r.radiant_lead === "number")
    .map((r) => ({
      matchId: String(r.match_id),
      leagueId: Number(r.league_id || 0),
      gameTimeSec: r.game_time,
      radiantLead: r.radiant_lead,
      radiantName: String(r.team_name_radiant || "Radiant"),
      direName: String(r.team_name_dire || "Dire"),
      radiantScore: Number(r.radiant_score || 0),
      direScore: Number(r.dire_score || 0),
      fetchedAt: now,
      raw: {
        match_id: r.match_id,
        league_id: r.league_id,
        game_time: r.game_time,
        radiant_lead: r.radiant_lead,
        radiant_score: r.radiant_score,
        dire_score: r.dire_score,
        team_name_radiant: r.team_name_radiant,
        team_name_dire: r.team_name_dire,
        last_update_time: r.last_update_time,
      },
    }));
}

export async function fetchLiveGames(): Promise<LiveGame[]> {
  return parseLive(await getJson(`${BASE}/live`));
}

/** Facts from a finished match. Objective-based facts are null until the replay is parsed. */
export interface PostMatch {
  durationSec: number;
  radiantWin: boolean;
  radiantName: string | null;
  direName: string | null;
  goldAdv: number[] | null; // radiant_gold_adv per minute
  totalKills: number | null; // radiant_score + dire_score
  parsed: boolean; // objectives available
  firstBlood: { side: "radiant" | "dire"; time: number } | null;
  roshanKills: { side: "radiant" | "dire" | null; time: number }[]; // [] when parsed and none
  firstTower: { lostBy: "radiant" | "dire"; time: number; key: string } | null;
}

const sideOfSlot = (slot: unknown): "radiant" | "dire" | null =>
  typeof slot === "number" ? (slot < 128 ? "radiant" : "dire") : null;
const sideOfTeam = (t: unknown): "radiant" | "dire" | null => (t === 2 ? "radiant" : t === 3 ? "dire" : null);

/** Pure parser (unit-tested). */
export function parsePostMatch(m: any): PostMatch | null {
  if (!m || typeof m.duration !== "number" || typeof m.radiant_win !== "boolean") return null;
  const adv = Array.isArray(m.radiant_gold_adv) ? m.radiant_gold_adv.filter((x: unknown) => typeof x === "number") : null;
  const objectives: any[] = Array.isArray(m.objectives) ? m.objectives : [];
  const parsed = objectives.length > 0;

  const fbObj = objectives.find((o) => o?.type === "CHAT_MESSAGE_FIRSTBLOOD");
  const fbSide = fbObj ? sideOfSlot(fbObj.player_slot) : null;

  const roshanKills = objectives
    .filter((o) => o?.type === "CHAT_MESSAGE_ROSHAN_KILL")
    .map((o) => ({ side: sideOfTeam(o.team), time: Number(o.time) }))
    .sort((a, b) => a.time - b.time);

  const towers = objectives
    .filter((o) => o?.type === "building_kill" && typeof o.key === "string" && o.key.includes("tower"))
    .sort((a, b) => a.time - b.time);
  const t0 = towers[0];
  const firstTower = t0
    ? { lostBy: (t0.key.includes("goodguys") ? "radiant" : "dire") as "radiant" | "dire", time: Number(t0.time), key: t0.key }
    : null;

  const rs = typeof m.radiant_score === "number" ? m.radiant_score : null;
  const ds = typeof m.dire_score === "number" ? m.dire_score : null;

  return {
    durationSec: m.duration,
    radiantWin: m.radiant_win,
    radiantName: m.radiant_team?.name ?? m.radiant_name ?? null,
    direName: m.dire_team?.name ?? m.dire_name ?? null,
    goldAdv: adv && adv.length ? adv : null,
    totalKills: rs !== null && ds !== null ? rs + ds : null,
    parsed,
    firstBlood: fbSide && fbObj ? { side: fbSide, time: Number(fbObj.time) } : null,
    roshanKills,
    firstTower,
  };
}

export async function fetchPostMatch(matchId: string): Promise<PostMatch | null> {
  try {
    return parsePostMatch(await getJson(`${BASE}/matches/${matchId}`));
  } catch {
    return null;
  }
}

/** Recently finished pro matches (OpenDota /proMatches): used to link pre-match markets after the game. */
export interface ProMatch {
  matchId: string;
  startTime: number; // unix sec
  radiantName: string;
  direName: string;
  leagueName: string;
}

export function parseProMatches(rows: any[]): ProMatch[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r) => r && r.match_id && typeof r.start_time === "number" && r.radiant_name && r.dire_name)
    .map((r) => ({
      matchId: String(r.match_id),
      startTime: r.start_time,
      radiantName: String(r.radiant_name),
      direName: String(r.dire_name),
      leagueName: String(r.league_name ?? ""),
    }));
}

export async function fetchProMatches(): Promise<ProMatch[]> {
  return parseProMatches(await getJson(`${BASE}/proMatches`));
}

/** Ask OpenDota to parse a replay (needed for objectives / per-minute gold). Needs an API key to be reliable. */
export async function requestParse(matchId: string): Promise<boolean> {
  const u = `https://api.opendota.com/api/request/${matchId}${cfg.opendotaKey ? `?api_key=${cfg.opendotaKey}` : ""}`;
  const r = await fetch(u, { method: "POST" });
  return r.ok;
}
