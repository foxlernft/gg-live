/**
 * Live league games straight from Valve: IDOTA2Match_570/GetLiveLeagueGames (Steam Web API, free key).
 * Primary live source when GG_STEAM_KEY is set — the same data OpenDota relays, without its daily quota.
 * Net-worth lead is computed from the per-player net_worth in the scoreboard (Valve applies the
 * tournament stream delay, ~2 min, so this never leaks information ahead of the broadcast).
 */
import type { LiveGame } from "./opendota";

const URL_BASE = "https://api.steampowered.com/IDOTA2Match_570/GetLiveLeagueGames/v1/";

const sumNw = (ps: any[] | undefined) => (Array.isArray(ps) ? ps.reduce((a, p) => a + Number(p?.net_worth || 0), 0) : 0);

export function parseSteamLive(body: any, now = Math.floor(Date.now() / 1000)): LiveGame[] {
  const games: any[] = body?.result?.games;
  if (!Array.isArray(games)) return [];
  const out: LiveGame[] = [];
  for (const g of games) {
    const sb = g?.scoreboard;
    if (!g?.match_id) continue;
    // draft / pre-game: no scoreboard yet or duration 0 — still listed (game time 0) so the app can show "Draft";
    // markets only open from openFromSec, so nothing trades on it
    const dur = typeof sb?.duration === "number" && sb.duration > 0 ? sb.duration : 0;
    const rnw = sumNw(sb?.radiant?.players);
    const dnw = sumNw(sb?.dire?.players);
    out.push({
      matchId: String(g.match_id),
      leagueId: Number(g.league_id || 0),
      gameTimeSec: Math.floor(dur),
      radiantLead: rnw - dnw,
      radiantName: String(g.radiant_team?.team_name || "Radiant"),
      direName: String(g.dire_team?.team_name || "Dire"),
      radiantScore: Number(sb?.radiant?.score || 0),
      direScore: Number(sb?.dire?.score || 0),
      fetchedAt: now,
      raw: {
        source: "steam:GetLiveLeagueGames",
        match_id: g.match_id,
        league_id: g.league_id,
        duration: dur,
        radiant_net_worth: rnw,
        dire_net_worth: dnw,
        radiant_score: sb?.radiant?.score,
        dire_score: sb?.dire?.score,
        radiant_team: g.radiant_team?.team_name,
        dire_team: g.dire_team?.team_name,
        stream_delay_s: g.stream_delay_s,
      },
    });
  }
  // the same match can appear twice (lobby + broadcast); keep the most advanced snapshot
  const best = new Map<string, LiveGame>();
  for (const x of out) if (!best.has(x.matchId) || best.get(x.matchId)!.gameTimeSec < x.gameTimeSec) best.set(x.matchId, x);
  return [...best.values()];
}

export async function fetchSteamLive(key: string, leagueIds: string[]): Promise<LiveGame[]> {
  const ids = leagueIds.filter((x) => /^\d+$/.test(x));
  const urls = ids.length ? ids.map((id) => `${URL_BASE}?key=${key}&league_id=${id}`) : [`${URL_BASE}?key=${key}`];
  const all: LiveGame[] = [];
  for (const u of urls) {
    const res = await fetch(u, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`Steam ${res.status}`); // never echo the URL: it contains the key
    all.push(...parseSteamLive(await res.json()));
  }
  return all;
}
