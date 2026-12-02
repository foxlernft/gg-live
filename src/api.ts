/**
 * Read-only HTTP API for the GG Live app and the public stats page. No keys, no writes.
 *   GET /api/health
 *   GET /api/markets          all markets from the journal + current on-chain YES price (cached 10 s)
 *   GET /api/markets/:pda     one market
 *   GET /api/live             live Dota games (OpenDota, cached 20 s)
 *   GET /api/stats            totals for the public stats page
 *
 * Run: GG_CLUSTER=devnet GG_API_PORT=8787 npm run api   (put it behind your nginx at /live-api/)
 */
import http from "http";
import fs from "fs";
import path from "path";
import { PublicKey } from "@solana/web3.js";
import { i80f48ToNumber, priceFromReserves } from "@pm-amm/sdk/math";
import { cfg } from "./config";
import { makeReadOnlyClient } from "./chain";
import { fetchLiveGames } from "./feed/opendota";

const PORT = Number(process.env.GG_API_PORT || 8787);
const ORIGIN = process.env.GG_API_ORIGIN || "*"; // set to https://app.gg-terminal.com in production
const client = makeReadOnlyClient();
const journalPath = path.join(cfg.dataDir, `${cfg.cluster}-journal.json`);

const cache = new Map<string, { at: number; v: unknown }>();
async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const c = cache.get(key);
  if (c && Date.now() - c.at < ttlMs) return c.v as T;
  const v = await fn();
  cache.set(key, { at: Date.now(), v });
  return v;
}

// ---- net-worth lead history per live match (polled in the background, kept in memory) ----
const history = new Map<string, { at: number; pts: { gt: number; lead: number }[] }>();
let liveCache: Awaited<ReturnType<typeof fetchLiveGames>> = [];
async function pollLive() {
  try {
    liveCache = await fetchLiveGames();
    const now = Date.now();
    for (const g of liveCache) {
      const h = history.get(g.matchId) ?? { at: now, pts: [] };
      const last = h.pts[h.pts.length - 1];
      if (!last || last.gt !== g.gameTimeSec) h.pts.push({ gt: g.gameTimeSec, lead: g.radiantLead });
      if (h.pts.length > 600) h.pts.shift();
      h.at = now;
      history.set(g.matchId, h);
    }
    for (const [id, h] of history) if (now - h.at > 3 * 3600_000) history.delete(id);
  } catch {
    /* keep last cache */
  }
}
pollLive();
setInterval(pollLive, 20_000);

function readJournal(): { markets: any[] } {
  try {
    return JSON.parse(fs.readFileSync(journalPath, "utf8"));
  } catch {
    return { markets: [] };
  }
}

/** Current YES price from pool reserves. (Volume isn't stored on-chain; it comes from indexing swaps — later.) */
async function priceOf(pda: string): Promise<{ yes: number | null }> {
  return cached(`p:${pda}`, 10_000, async () => {
    const acc = await client.fetchMarket(new PublicKey(pda));
    if (!acc) return { yes: null };
    const ry = i80f48ToNumber(acc.reserveYes);
    const rn = i80f48ToNumber(acc.reserveNo);
    const remaining = Math.max(1, Number(acc.endTs.toString()) - Math.floor(Date.now() / 1000));
    const lEff = i80f48ToNumber(acc.lZero) * Math.sqrt(remaining);
    const yes = lEff > 0 ? priceFromReserves(ry, rn, lEff) : null;
    return { yes: yes === null ? null : Math.round(yes * 1000) / 1000 };
  });
}

async function marketsWithPrices() {
  const j = readJournal();
  const out = [];
  for (const m of j.markets) {
    let price = { yes: null as number | null };
    if (m.status === "open") {
      try {
        price = await priceOf(m.market);
      } catch {
        /* RPC hiccup: serve without price */
      }
    }
    out.push({ ...m, price });
  }
  return out;
}

function send(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": ORIGIN,
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://x");
  const p = url.pathname.replace(/^\/live-api/, "");
  try {
    if (req.method !== "GET") return send(res, 405, { error: "GET only" });
    if (p === "/api/health") return send(res, 200, { ok: true, cluster: cfg.cluster });
    if (p === "/api/markets") return send(res, 200, { cluster: cfg.cluster, markets: await cached("markets", 5_000, marketsWithPrices) });
    if (p.startsWith("/api/markets/")) {
      const pda = p.split("/")[3];
      const m = (await cached("markets", 5_000, marketsWithPrices)).find((x: any) => x.market === pda);
      return m ? send(res, 200, m) : send(res, 404, { error: "not found" });
    }
    if (p === "/api/live") return send(res, 200, { games: liveCache });
    if (p.startsWith("/api/history/")) {
      const id = p.split("/")[3];
      return send(res, 200, { match_id: id, points: history.get(id)?.pts ?? [] });
    }
    if (p === "/api/stats") {
      const ms = readJournal().markets;
      const by = (s: string) => ms.filter((m: any) => m.status === s).length;
      return send(res, 200, {
        cluster: cfg.cluster,
        markets_total: ms.length,
        open: by("open"),
        closed_awaiting_resolution: by("closed"),
        resolved: by("resolved"),
        manual_review: by("manual"),
        last_resolutions: ms.filter((m: any) => m.resolution).slice(0, 20).map((m: any) => ({ name: m.name, side: m.resolution.side, memo_tx: m.resolution.memo_tx, resolve_tx: m.resolution.resolve_tx })),
      });
    }
    return send(res, 404, { error: "unknown route" });
  } catch (e) {
    return send(res, 500, { error: e instanceof Error ? e.message : String(e) });
  }
});

server.listen(PORT, "127.0.0.1", () => console.log(`GG Live API on 127.0.0.1:${PORT} (${cfg.cluster})`));
