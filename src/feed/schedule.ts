/**
 * Upcoming Dota 2 series, used to open PRE-MATCH markets that close at the scheduled start.
 * Source: Polymarket Gamma (public, no key) — the same matches the terminal already lists.
 * Closing at the scheduled start is safe: series start at or after schedule, not before.
 *
 * Title format expected: "Dota 2: Team A vs Team B (BO3) - League ..." (verify on first run;
 * unparsable titles are skipped, never guessed).
 */
export interface Scheduled {
  key: string; // stable id: polymarket event id
  teamA: string;
  teamB: string;
  bestOf: number;
  startTs: number; // unix sec
  title: string;
  league: string; // eventMetadata.league, else the title suffix after " - "
}

const GAMMA = "https://gamma-api.polymarket.com";

const TITLE_RE = /dota\s*2\s*:\s*(.+?)\s+vs\.?\s+(.+?)\s*\(\s*bo\s*(\d)\s*\)/i;

export function parseEvents(rows: any[]): Scheduled[] {
  if (!Array.isArray(rows)) return [];
  const out: Scheduled[] = [];
  for (const e of rows) {
    const title = String(e?.title ?? "");
    const m = TITLE_RE.exec(title);
    if (!m) continue;
    const start = Date.parse(e.startTime || e.gameStartTime || e.endDate || "");
    if (!Number.isFinite(start)) continue;
    out.push({
      key: `pm${e.id}`,
      teamA: m[1].trim(),
      teamB: m[2].trim(),
      bestOf: Number(m[3]),
      startTs: Math.floor(start / 1000),
      title,
      league: String(e?.eventMetadata?.league || title.split(" - ").slice(1).join(" - ") || ""),
    });
  }
  return out;
}

/** Keep only series of the tournaments we cover (matched on league name and title). */
export function onlyLeagues(rows: Scheduled[], re: RegExp): Scheduled[] {
  return rows.filter((s) => re.test(s.league) || re.test(s.title));
}

export async function fetchUpcoming(re?: RegExp): Promise<Scheduled[]> {
  const url = `${GAMMA}/events?tag_slug=dota-2&closed=false&limit=100`;
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`gamma ${res.status}`);
  const all = parseEvents(await res.json());
  return re ? onlyLeagues(all, re) : all;
}

/** Loose team-name match between sources ("Team Spirit" ~ "Spirit", "Nigma Galaxy" ~ "nigma"). */
export function normTeam(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\b(team|esports|e-sports|gaming|club|academy|acad)\b/g, "")
    .replace(/[^a-z0-9]+/g, "");
}

export function sameTeam(a: string, b: string): boolean {
  const x = normTeam(a);
  const y = normTeam(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 4 && long.includes(short);
}
