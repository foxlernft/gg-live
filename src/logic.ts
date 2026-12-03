/**
 * Pure market rules (no network). Unit-tested in scripts/test-logic.ts.
 *
 * Market: "Radiant leads in net worth at CHECKPOINT game time?"
 *   YES  if Radiant's net-worth lead at the checkpoint is > 0
 *   NO   if it is <= 0 (a dead-even tie resolves NO)
 *   If the game ends before the checkpoint: YES if Radiant won, NO if Dire won.
 *
 * Resolution sources, in order:
 *   1. live snapshot: first snapshot with game time in [checkpoint, checkpoint + tolerance]
 *   2. post-match:    OpenDota radiant_gold_adv[checkpoint minute] (public, anyone can check)
 *   3. post-match:    game ended before checkpoint -> match winner
 *   none yet        -> wait; after giveUp -> flag for manual review (never guess)
 */
import type { LiveGame, PostMatch } from "./feed/opendota";

export interface Snapshot {
  gameTimeSec: number;
  radiantLead: number;
  fetchedAt: number;
  raw: Record<string, unknown>;
}

export type Decision =
  | { kind: "resolve"; side: "yes" | "no"; source: string; evidence: Record<string, unknown> }
  | { kind: "wait"; reason: string }
  | { kind: "manual"; reason: string };

const enc = new TextEncoder();

export function fmtClock(sec: number) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Fit "<pre><A> vs <B><tail>" into 64 bytes (program limit) by trimming the longer team name. */
export function fitName(pre: string, a: string, b: string, tail: string, sep = " vs "): string {
  const clean = (s: string) => s.replace(/\s+/g, " ").trim() || "?";
  let r = clean(a);
  let d = clean(b);
  const build = () => `${pre}${r}${sep}${d}${tail}`;
  let name = build();
  while (enc.encode(name).length > 64 && (r.length > 3 || d.length > 3)) {
    if (r.length >= d.length) r = r.slice(0, -1);
    else d = d.slice(0, -1);
    name = build();
  }
  if (enc.encode(name).length > 64) name = Buffer.from(name).subarray(0, 64).toString("utf8").replace(/\uFFFD$/, "");
  return name;
}

/** Live market name: "Dota: A vs B NW lead @20:00?" */
export function marketName(radiant: string, dire: string, checkpointSec: number): string {
  return fitName("Dota: ", radiant, dire, ` NW lead @${fmtClock(checkpointSec)}?`);
}

// ---------- pre-match markets (map 1 of a scheduled series) ----------

export type PreKind = "fb" | "rosh20" | "kills" | "tower1";
export const PRE_KINDS: PreKind[] = ["fb", "rosh20", "kills", "tower1"];

/** Short on-chain name (<= 64 bytes); team-based kinds ask about team A (first team in the schedule). */
export function preName(kind: PreKind, a: string, b: string, killsLine: number): string {
  const clean = (s: string) => s.replace(/\s+/g, " ").trim() || "?";
  let A = clean(a);
  let B = clean(b);
  const build = () => {
    const q: Record<PreKind, string> = {
      fb: `First blood ${A}?`,
      rosh20: "Roshan before 20:00?",
      kills: `Kills over ${killsLine}?`,
      tower1: `First tower ${A}?`,
    };
    return `M1 ${A} v ${B}: ${q[kind]}`;
  };
  let name = build();
  while (enc.encode(name).length > 64 && (A.length > 3 || B.length > 3)) {
    if (A.length >= B.length) A = A.slice(0, -1);
    else B = B.slice(0, -1);
    name = build();
  }
  return name;
}

export type Side = "radiant" | "dire";

/** Link a scheduled series to a live game by team names; tells which side team A plays. */
export function linkGame(
  teamA: string,
  teamB: string,
  games: Pick<LiveGame, "matchId" | "radiantName" | "direName" | "gameTimeSec">[],
  same: (x: string, y: string) => boolean,
): { matchId: string; sideA: Side; gameTimeSec: number } | null {
  for (const g of games) {
    if (same(teamA, g.radiantName) && same(teamB, g.direName)) return { matchId: g.matchId, sideA: "radiant", gameTimeSec: g.gameTimeSec };
    if (same(teamA, g.direName) && same(teamB, g.radiantName)) return { matchId: g.matchId, sideA: "dire", gameTimeSec: g.gameTimeSec };
  }
  return null;
}

/**
 * Link a scheduled series to its FIRST map among finished pro matches:
 * both teams match, map started no earlier than 30 min before the scheduled start
 * and within 3 h after it. Returns the earliest such map.
 */
export function linkFinished(
  teamA: string,
  teamB: string,
  scheduledStart: number,
  matches: { matchId: string; startTime: number; radiantName: string; direName: string }[],
  same: (x: string, y: string) => boolean,
): { matchId: string; sideA: Side; startTime: number } | null {
  const c = matches
    .filter((m) => m.startTime >= scheduledStart - 1800 && m.startTime <= scheduledStart + 3 * 3600)
    .map((m) => {
      if (same(teamA, m.radiantName) && same(teamB, m.direName)) return { matchId: m.matchId, sideA: "radiant" as Side, startTime: m.startTime };
      if (same(teamA, m.direName) && same(teamB, m.radiantName)) return { matchId: m.matchId, sideA: "dire" as Side, startTime: m.startTime };
      return null;
    })
    .filter((x): x is { matchId: string; sideA: Side; startTime: number } => !!x)
    .sort((a, b) => a.startTime - b.startTime);
  return c[0] ?? null;
}

/**
 * Pre-match resolution. YES means:
 *   fb      team A draws first blood
 *   rosh20  Roshan is killed (by anyone) before 20:00 game time
 *   kills   total kills > line (use .5 lines, so no ties)
 *   tower1  team A destroys the first tower
 * Never guesses: missing data -> wait, then manual review.
 */
export function decidePre(args: {
  kind: PreKind;
  sideA: Side | null;
  killsLine: number;
  post: PostMatch | null;
  secondsSinceClose: number;
  giveUpSec: number;
}): Decision {
  const { kind, sideA, post } = args;
  const wait = (reason: string): Decision =>
    args.secondsSinceClose > args.giveUpSec ? { kind: "manual", reason } : { kind: "wait", reason };
  if (!post) return wait("match not finished / not found yet");
  if ((kind === "fb" || kind === "tower1") && !sideA) return wait("game not linked to team sides");

  switch (kind) {
    case "kills":
      if (post.totalKills === null) return wait("no kill totals");
      return { kind: "resolve", side: post.totalKills > args.killsLine ? "yes" : "no", source: "post_score", evidence: { total_kills: post.totalKills, line: args.killsLine } };
    case "rosh20": {
      if (!post.parsed) return wait("replay not parsed yet");
      const first = post.roshanKills[0];
      const yes = !!first && first.time < 1200;
      return { kind: "resolve", side: yes ? "yes" : "no", source: "post_objectives", evidence: { first_roshan_kill_sec: first ? first.time : null, duration_sec: post.durationSec } };
    }
    case "fb":
      if (!post.parsed) return wait("replay not parsed yet");
      if (!post.firstBlood) return { kind: "manual", reason: "parsed match has no first blood event" };
      return { kind: "resolve", side: post.firstBlood.side === sideA ? "yes" : "no", source: "post_objectives", evidence: { first_blood: post.firstBlood, team_a_side: sideA } };
    case "tower1":
      if (!post.parsed) return wait("replay not parsed yet");
      if (!post.firstTower) return { kind: "manual", reason: "parsed match has no tower kill" };
      return { kind: "resolve", side: post.firstTower.lostBy !== sideA ? "yes" : "no", source: "post_objectives", evidence: { first_tower: post.firstTower, team_a_side: sideA } };
  }
}

/**
 * Opening price from the current net-worth lead, using the same Gaussian model pm-AMM assumes:
 * the lead is a random walk with volatility sigma (gold per sqrt(second)), so
 *   P(lead at checkpoint > 0) = Phi(lead / (sigma * sqrt(remaining)))
 * Clamped to 10%..90% so a seed never starts near-certain. Returns basis points (program: 100..9900).
 */
export function seedPriceBps(radiantLead: number, remainingSec: number, sigma: number): number {
  const sd = sigma * Math.sqrt(Math.max(remainingSec, 1));
  const p = normCdf(radiantLead / sd);
  const clamped = Math.min(0.9, Math.max(0.1, p));
  return Math.round(clamped * 10_000);
}

function normCdf(z: number): number {
  // Abramowitz-Stegun 7.1.26 via erf, error < 1.5e-7
  const t = 1 / (1 + 0.3275911 * (Math.abs(z) / Math.SQRT2));
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-(z * z) / 2);
  return z >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

export interface OpenPlan {
  ok: boolean;
  reason?: string;
  durationSecs?: number;
}

/**
 * Decide whether to open a market on this live game now, and for how long.
 * Trading must close BEFORE the checkpoint can happen: game clock never runs faster than
 * real time (pauses only delay it), so now + (checkpoint - gameTime) - buffer is safe.
 */
export function planOpen(
  g: Pick<LiveGame, "gameTimeSec" | "leagueId">,
  o: { checkpointSec: number; openFromSec: number; openUntilSec: number; closeBufferSec: number; minDurationSec: number; requireLeague: boolean },
): OpenPlan {
  if (o.requireLeague && !(g.leagueId > 0)) return { ok: false, reason: "no league" };
  if (g.gameTimeSec < o.openFromSec) return { ok: false, reason: "too early" };
  if (g.gameTimeSec > o.openUntilSec) return { ok: false, reason: "too late" };
  const durationSecs = Math.floor(o.checkpointSec - g.gameTimeSec - o.closeBufferSec);
  if (durationSecs < o.minDurationSec) return { ok: false, reason: "not enough time before checkpoint" };
  return { ok: true, durationSecs };
}

export function decide(args: {
  checkpointSec: number;
  liveToleranceSec: number;
  snapshots: Snapshot[];
  post: PostMatch | null;
  secondsSinceClose: number;
  giveUpSec: number;
}): Decision {
  const { checkpointSec, liveToleranceSec, snapshots, post } = args;
  const sideOf = (lead: number): "yes" | "no" => (lead > 0 ? "yes" : "no");

  // 1. live snapshot near the checkpoint
  const near = snapshots
    .filter((s) => s.gameTimeSec >= checkpointSec && s.gameTimeSec <= checkpointSec + liveToleranceSec)
    .sort((a, b) => a.gameTimeSec - b.gameTimeSec)[0];
  if (near) {
    return { kind: "resolve", side: sideOf(near.radiantLead), source: "live", evidence: near.raw };
  }

  // 2/3. finished match
  if (post) {
    const minute = Math.floor(checkpointSec / 60);
    if (post.durationSec < checkpointSec) {
      return {
        kind: "resolve",
        side: post.radiantWin ? "yes" : "no",
        source: "post_winner",
        evidence: { rule: "game ended before checkpoint", duration_sec: post.durationSec, radiant_win: post.radiantWin },
      };
    }
    if (post.goldAdv && post.goldAdv.length > minute) {
      return {
        kind: "resolve",
        side: sideOf(post.goldAdv[minute]),
        source: "post_gold_adv",
        evidence: { minute, radiant_gold_adv: post.goldAdv[minute] },
      };
    }
  }

  if (args.secondsSinceClose > args.giveUpSec) {
    return { kind: "manual", reason: "no live snapshot near checkpoint and no parsed post-match data" };
  }
  return { kind: "wait", reason: post ? "match finished, replay not parsed yet" : "waiting for checkpoint data" };
}
