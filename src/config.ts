import fs from "fs";
import path from "path";
import { Keypair, PublicKey } from "@solana/web3.js";

export type Cluster = "devnet" | "mainnet";

export const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");

const USDC = {
  devnet: new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"), // mock USDC (mUSDC)
  mainnet: new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), // real USDC
};

const DEFAULT_RPC = {
  devnet: "https://api.devnet.solana.com",
  mainnet: "https://api.mainnet-beta.solana.com",
};

function num(name: string, def: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return def;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got "${v}"`);
  return n;
}

export const cluster: Cluster = (process.env.GG_CLUSTER as Cluster) || "devnet";
if (cluster !== "devnet" && cluster !== "mainnet") {
  throw new Error(`GG_CLUSTER must be devnet or mainnet, got "${cluster}"`);
}
// Real money guard: mainnet needs an explicit second switch.
if (cluster === "mainnet" && process.env.GG_I_UNDERSTAND_REAL_MONEY !== "yes") {
  throw new Error("Mainnet uses real USDC. Set GG_I_UNDERSTAND_REAL_MONEY=yes to continue.");
}

export const cfg = {
  cluster,
  rpc: process.env.GG_RPC_URL || DEFAULT_RPC[cluster],
  usdcMint: USDC[cluster],
  keypairPath: process.env.GG_KEYPAIR || path.resolve(__dirname, "..", "keys", `${cluster}-authority.json`),
  dataDir: process.env.GG_DATA_DIR || path.resolve(__dirname, "..", "data"),
  opendotaKey: process.env.OPENDOTA_API_KEY || process.env.GG_OPENDOTA_KEY || "",
  steamKey: process.env.GG_STEAM_KEY || "", // Valve Web API key: primary live source when set

  // Market design: "Radiant leads in net worth at <checkpoint> game time?"
  checkpointSec: num("GG_CHECKPOINT_SEC", 20 * 60), // 20:00 game time
  openFromSec: num("GG_OPEN_FROM_SEC", 3 * 60), // open market no earlier than 03:00
  openUntilSec: num("GG_OPEN_UNTIL_SEC", 12 * 60), // and no later than 12:00
  // Trading closes this many seconds BEFORE the checkpoint is expected in real time.
  // Game clock can only run late (pauses), never early, so closing early keeps the
  // outcome unknown while trading is open.
  closeBufferSec: num("GG_CLOSE_BUFFER_SEC", 60),
  minDurationSec: 360, // program minimum is 300 s measured on-chain; 60 s margin for clock drift and confirmation

  // Net-worth lead volatility for the opening price (gold per sqrt(second)); ~80 => ~2k gold per 10 min.
  sigmaGold: num("GG_SIGMA_GOLD", 80),
  // fair-value keeper on live markets: off = GG_KEEPER=off
  keeper: process.env.GG_KEEPER !== "off",
  keeperBand: num("GG_KEEPER_BAND", 0.03), // act when |pool − fair| > 3 pp
  keeperStepUsdc: num("GG_KEEPER_STEP_USDC", 15), // max per trade
  keeperMarketUsdc: num("GG_KEEPER_MARKET_USDC", 80), // max total per market
  // Pre-match markets on map 1 of scheduled series (schedule: Polymarket Gamma)
  preEnabled: process.env.GG_PRE !== "no",
  preOpenLeadSec: num("GG_PRE_LEAD_SEC", 6 * 3600), // open when the series starts within this window
  preKillsLine: num("GG_KILLS_LINE", 50.5),
  prePriceBps: {
    fb: num("GG_PRICE_FB", 5000),
    rosh20: num("GG_PRICE_ROSH20", 4500),
    kills: num("GG_PRICE_KILLS", 5000),
    tower1: num("GG_PRICE_TOWER1", 5000),
  } as Record<string, number>,
  schedulePollSec: num("GG_SCHEDULE_POLL_SEC", 600),
  seedUsdc: num("GG_SEED_USDC", cluster === "devnet" ? 50 : 20), // initial liquidity per market (human units)
  maxOpenMarkets: num("GG_MAX_OPEN_MARKETS", cluster === "devnet" ? 24 : 4),
  maxSeedTotalUsdc: num("GG_MAX_SEED_TOTAL_USDC", cluster === "devnet" ? 1200 : 100),
  pollSec: num("GG_POLL_SEC", 30), // public devnet RPC rate limits; keep >= 15
  // Resolution: accept a live snapshot within this window after the checkpoint...
  liveToleranceSec: num("GG_LIVE_TOLERANCE_SEC", 60),
  // ...otherwise fall back to the post-match per-minute gold advantage from OpenDota.
  // If neither is available after this long, the market is flagged for manual review.
  resolveGiveUpSec: num("GG_RESOLVE_GIVE_UP_SEC", 3 * 3600),
  // Only open markets on leagues with at least this tier (OpenDota live "league_id" > 0 = pro/semipro).
  requireLeague: process.env.GG_REQUIRE_LEAGUE !== "no",
  // Only these tournaments: OpenDota league ids for live games, name pattern for the Polymarket schedule.
  // Default: DreamLeague Season 30 (OpenDota league 20635). Set GG_LEAGUES=all to watch every league.
  leagueIds: (process.env.GG_LEAGUES || "20635").split(",").map((x) => x.trim()).filter(Boolean),
  leagueNameRe: new RegExp(process.env.GG_LEAGUE_NAMES || "dreamleague", "i"),
};

export function loadKeypair(p = cfg.keypairPath): Keypair {
  if (!fs.existsSync(p)) {
    throw new Error(`Keypair not found at ${p}. Run: npm run wallet`);
  }
  const raw = JSON.parse(fs.readFileSync(p, "utf8"));
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

export function ensureDir(d: string) {
  fs.mkdirSync(d, { recursive: true });
}
