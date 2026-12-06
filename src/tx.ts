/**
 * Sponsored transactions for app users (Privy embedded Solana wallets).
 *
 * The user never needs SOL: the server builds the transaction with feePayer = sponsor,
 * creates any missing token accounts with the sponsor as rent payer, partially signs as
 * sponsor and returns it base64. The app asks the user's wallet to sign and posts it back
 * to /api/tx/send. The sponsor's signature covers the whole message, so the client cannot
 * alter the instructions without invalidating it.
 *
 * Abuse limits: per-wallet rate limit, per-trade size cap, sponsor balance floor,
 * and /send only accepts transactions this server built in the last 2 minutes.
 */
import fs from "fs";
import { createHash } from "crypto";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  createTransferInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import type { PmAmmClient } from "@pm-amm/sdk";
import { cfg } from "./config";
import { makeConnection, makeReadOnlyClient, quoteBuy } from "./chain";

const PROTOCOL_DAO = new PublicKey("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");
const CU_HEAVY = 1_400_000; // simulation only
const CU_LIMIT = Number(process.env.GG_CU_LIMIT || 900_000); // swap uses ~550k
const CU_PRICE = Number(process.env.GG_CU_PRICE || 20_000); // micro-lamports; ~0.00002 SOL per trade, gets us landed on busy devnet
export const sponsorPath = process.env.GG_SPONSOR_KEY || `keys/${cfg.cluster}-sponsor.json`;
const MAX_TRADE_USDC = Number(process.env.GG_MAX_TRADE_USDC || (cfg.cluster === "devnet" ? 200 : 25));
const SPONSOR_FLOOR_SOL = Number(process.env.GG_SPONSOR_FLOOR_SOL || 0.05);
const PER_WALLET_PER_HOUR = Number(process.env.GG_TX_PER_HOUR || 40);

let sponsor: Keypair | null = null;
export function loadSponsor(): Keypair | null {
  if (sponsor) return sponsor;
  try {
    sponsor = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(sponsorPath, "utf8"))));
  } catch {
    sponsor = null;
  }
  return sponsor;
}

const connection = makeConnection();
const client: PmAmmClient = makeReadOnlyClient();

export class TxError extends Error {
  constructor(public code: number, msg: string) {
    super(msg);
  }
}

// ---- rate limit + built-tx registry ----
const hits = new Map<string, number[]>();
function rateLimit(key: string) {
  const now = Date.now();
  const arr = (hits.get(key) ?? []).filter((t) => now - t < 3600_000);
  if (arr.length >= PER_WALLET_PER_HOUR) throw new TxError(429, "too many transactions, try later");
  arr.push(now);
  hits.set(key, arr);
}
const built = new Map<string, number>(); // sha256(message) -> built at
function remember(msg: Buffer) {
  const now = Date.now();
  for (const [k, t] of built) if (now - t > 120_000) built.delete(k);
  built.set(createHash("sha256").update(msg).digest("hex"), now);
}

export function parseWallet(s: unknown): PublicKey {
  try {
    const pk = new PublicKey(String(s));
    if (!PublicKey.isOnCurve(pk.toBytes())) throw new Error();
    return pk;
  } catch {
    throw new TxError(400, "bad wallet");
  }
}

async function requireSponsor(): Promise<Keypair> {
  const sp = loadSponsor();
  if (!sp) throw new TxError(503, "trading is not enabled on this server (no sponsor key)");
  const bal = await connection.getBalance(sp.publicKey);
  if (bal < SPONSOR_FLOOR_SOL * LAMPORTS_PER_SOL) throw new TxError(503, "gas sponsor is out of SOL, try later");
  return sp;
}

async function openMarket(pda: PublicKey) {
  const m = await client.fetchMarket(pda);
  if (!m) throw new TxError(404, "market not found");
  return m;
}

function ataIx(payer: PublicKey, owner: PublicKey, mint: PublicKey, offCurve = false) {
  const ata = getAssociatedTokenAddressSync(mint, owner, offCurve);
  return createAssociatedTokenAccountIdempotentInstruction(payer, ata, owner, mint);
}

async function finish(sp: Keypair, ixs: TransactionInstruction[]) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: sp.publicKey, blockhash, lastValidBlockHeight });
  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: CU_LIMIT }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: CU_PRICE }),
    ...ixs,
  );
  tx.partialSign(sp);
  const msg = tx.serializeMessage();
  remember(msg);
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
}

/** Shared account setup for swaps: user yes/no/usdc ATAs, DAO + creator fee ATAs (all idempotent, sponsor pays rent). */
function swapPre(sp: Keypair, user: PublicKey, market: PublicKey, mint: PublicKey, authority: PublicKey) {
  return [
    ataIx(sp.publicKey, user, client.yesMint(market)),
    ataIx(sp.publicKey, user, client.noMint(market)),
    ataIx(sp.publicKey, user, mint),
    ataIx(sp.publicKey, PROTOCOL_DAO, mint, true),
    ataIx(sp.publicKey, authority, mint, true),
  ];
}

function assertTradable(m: any) {
  if (m.resolved) throw new TxError(409, "market already resolved");
  if (Number(m.endTs.toString()) <= Math.floor(Date.now() / 1000) + 5) throw new TxError(409, "market closed");
}

/**
 * Exact output by simulation: run the swap with minOutput = 1 and read the user's
 * output-token account after it. The off-chain pm-AMM estimate drifts from the program
 * (time decay of L_eff, rounding), so we never trust it for minOutput.
 */
async function simulateOut(sp: Keypair, ixs: TransactionInstruction[], outAta: PublicKey): Promise<bigint> {
  let before = 0n;
  try {
    before = BigInt((await connection.getTokenAccountBalance(outAta)).value.amount);
  } catch {
    /* account will be created by the tx */
  }
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({
    payerKey: sp.publicKey,
    recentBlockhash: blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: CU_HEAVY }), ...ixs],
  }).compileToV0Message();
  const sim = await connection.simulateTransaction(new VersionedTransaction(msg), {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: "confirmed",
    accounts: { addresses: [outAta.toBase58()], encoding: "base64" },
  });
  if (sim.value.err) {
    const log = (sim.value.logs ?? []).find((l) => l.includes("Error Message")) ?? JSON.stringify(sim.value.err);
    throw new TxError(409, `trade rejected: ${log.replace(/^.*Error Message: /, "")}`);
  }
  const acc = sim.value.accounts?.[0];
  if (!acc) throw new TxError(502, "simulation returned no account");
  const data = Buffer.from(acc.data[0], "base64");
  return data.readBigUInt64LE(64) - before; // SPL token account: amount at offset 64
}

const SLIPPAGE = Number(process.env.GG_SLIPPAGE || 0.03);
const withSlippage = (x: bigint) => {
  const v = (x * BigInt(Math.round((1 - SLIPPAGE) * 10_000))) / 10_000n;
  return v > 0n ? v : 1n;
};

export async function buildBuy(body: any) {
  const user = parseWallet(body.wallet);
  const market = new PublicKey(String(body.market));
  const side = body.side === "no" ? "no" : "yes";
  const usdc = Number(body.usdc);
  if (!(usdc >= 0.5 && usdc <= MAX_TRADE_USDC)) throw new TxError(400, `amount must be 0.5–${MAX_TRADE_USDC} USDC`);
  rateLimit(user.toBase58());
  const sp = await requireSponsor();
  const m = await openMarket(market);
  assertTradable(m);
  const q = await quoteBuy(client, market, side, usdc);
  const direction = side === "yes" ? "usdcToYes" : "usdcToNo";
  const pre = swapPre(sp, user, market, m.collateralMint, m.authority);
  const mk = (minOutput: number | bigint) =>
    client.ix.swap({ signer: user, market, direction, amountIn: q.amountInMicro, minOutput: Number(minOutput), creatorAuthority: m.authority, collateralMint: m.collateralMint });
  const outMint = side === "yes" ? client.yesMint(market) : client.noMint(market);
  const out = await simulateOut(sp, [...pre, await mk(1)], getAssociatedTokenAddressSync(outMint, user));
  if (out <= 0n) throw new TxError(409, "trade would return nothing");
  const tx = await finish(sp, [...pre, await mk(withSlippage(out))]);
  q.expectedOut = Number(out) / 1e6;
  return { tx, quote: { side, usdc, expectedShares: q.expectedOut, priceBefore: q.priceBefore, priceAfter: q.priceAfter } };
}

export async function buildSell(body: any) {
  const user = parseWallet(body.wallet);
  const market = new PublicKey(String(body.market));
  const side = body.side === "no" ? "no" : "yes";
  const shares = Number(body.shares);
  if (!(shares > 0)) throw new TxError(400, "bad shares");
  rateLimit(user.toBase58());
  const sp = await requireSponsor();
  const m = await openMarket(market);
  assertTradable(m);
  const amountIn = Math.floor(shares * 1e6);
  const pre = swapPre(sp, user, market, m.collateralMint, m.authority);
  const mk = (minOutput: number | bigint) =>
    client.ix.swap({ signer: user, market, direction: side === "yes" ? "yesToUsdc" : "noToUsdc", amountIn, minOutput: Number(minOutput), creatorAuthority: m.authority, collateralMint: m.collateralMint });
  const out = await simulateOut(sp, [...pre, await mk(1)], getAssociatedTokenAddressSync(m.collateralMint, user));
  if (out <= 0n) throw new TxError(409, "trade would return nothing");
  const minOut = withSlippage(out);
  const tx = await finish(sp, [...pre, await mk(minOut)]);
  return { tx, quote: { side, shares, expectedUsdc: Number(out) / 1e6, minUsdc: Number(minOut) / 1e6 } };
}

export async function buildClaim(body: any) {
  const user = parseWallet(body.wallet);
  const market = new PublicKey(String(body.market));
  rateLimit(user.toBase58());
  const sp = await requireSponsor();
  const m = await openMarket(market);
  if (!m.resolved) throw new TxError(409, "market not resolved yet");
  const pre = [
    ataIx(sp.publicKey, user, client.yesMint(market)),
    ataIx(sp.publicKey, user, client.noMint(market)),
    ataIx(sp.publicKey, user, m.collateralMint),
  ];
  const ix = await client.ix.claimWinnings({ signer: user, market, collateralMint: m.collateralMint });
  return { tx: await finish(sp, [...pre, ix]) };
}

export async function sendSigned(body: any) {
  let tx: Transaction;
  try {
    tx = Transaction.from(Buffer.from(String(body.tx), "base64"));
  } catch {
    throw new TxError(400, "bad transaction");
  }
  const h = createHash("sha256").update(tx.serializeMessage()).digest("hex");
  if (!built.has(h)) throw new TxError(400, "unknown or expired transaction, build it again");
  if (!tx.verifySignatures(true)) throw new TxError(400, "missing signature");
  built.delete(h);
  const raw = tx.serialize();
  const sig = await connection.sendRawTransaction(raw, { skipPreflight: false, maxRetries: 0 });
  // Public RPCs drop transactions under load: rebroadcast every 2 s until confirmed or the blockhash expires.
  const lastValid = tx.lastValidBlockHeight!;
  for (;;) {
    const st = (await connection.getSignatureStatuses([sig])).value[0];
    if (st?.err) throw new TxError(502, `transaction failed: ${JSON.stringify(st.err)}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) break;
    if ((await connection.getBlockHeight("confirmed")) > lastValid) {
      const fin = (await connection.getSignatureStatuses([sig], { searchTransactionHistory: true })).value[0];
      if (fin && !fin.err) break;
      throw new TxError(504, "network busy, transaction expired — nothing was spent, try again");
    }
    await new Promise((r) => setTimeout(r, 2000));
    connection.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
  }
  return { signature: sig };
}

// ---- faucet (devnet only) ----
// 1) the pm-AMM devnet mock-USDC faucet (1000 per call); 2) if it is capped or down, our own reserve:
//    the sponsor wallet sends GG_FAUCET_FALLBACK_USDC from its mUSDC balance (once per wallet per day).
//    The reserve refills itself from the pm-AMM faucet every hour (refillReserve, called by the API).
const FALLBACK_USDC = Number(process.env.GG_FAUCET_FALLBACK_USDC || 100);
const faucetHits = new Map<string, number>();
async function pmFaucet(wallet: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const r = await fetch("https://pm-amm-devnet.vercel.app/api/faucet", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet }),
    });
    const j: any = await r.json().catch(() => ({}));
    return r.ok ? { ok: true } : { ok: false, error: j?.error || `HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function faucet(body: any) {
  if (cfg.cluster !== "devnet") throw new TxError(403, "faucet is devnet only");
  const user = parseWallet(body.wallet);
  const key = user.toBase58();
  const last = faucetHits.get(key) ?? 0;
  if (Date.now() - last < 3600_000) throw new TxError(429, "Test USDC already sent — try again in an hour");
  const pm = await pmFaucet(key);
  if (pm.ok) {
    faucetHits.set(key, Date.now());
    return { ok: true, source: "pm-amm", usdc: 1000 };
  }
  // fallback: our reserve
  if (Date.now() - last < 24 * 3600_000 && last) throw new TxError(429, "Test USDC already sent today");
  const sp = await requireSponsor();
  const mint = cfg.usdcMint;
  const from = getAssociatedTokenAddressSync(mint, sp.publicKey);
  let have = 0;
  try {
    have = Number((await connection.getTokenAccountBalance(from)).value.uiAmount ?? 0);
  } catch { /* no reserve account yet */ }
  if (have < FALLBACK_USDC) throw new TxError(503, "Test USDC is out for now — try again in an hour");
  const to = getAssociatedTokenAddressSync(mint, user);
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: CU_PRICE }),
    createAssociatedTokenAccountIdempotentInstruction(sp.publicKey, to, user, mint),
    createTransferInstruction(from, to, sp.publicKey, Math.round(FALLBACK_USDC * 1e6)),
  );
  const sig = await connection.sendTransaction(tx, [sp], { skipPreflight: false });
  await connection.confirmTransaction(sig, "confirmed");
  faucetHits.set(key, Date.now());
  return { ok: true, source: "gg-live-reserve", usdc: FALLBACK_USDC, signature: sig };
}

/** Top up the sponsor's mUSDC reserve from the pm-AMM faucet (call hourly). */
export async function refillReserve(): Promise<string> {
  const sp = loadSponsor();
  if (!sp || cfg.cluster !== "devnet") return "skip";
  const r = await pmFaucet(sp.publicKey.toBase58());
  return r.ok ? "ok" : `failed: ${r.error}`;
}

export async function reserveUsdc(): Promise<number> {
  const sp = loadSponsor();
  if (!sp) return 0;
  try {
    return Number((await connection.getTokenAccountBalance(getAssociatedTokenAddressSync(cfg.usdcMint, sp.publicKey))).value.uiAmount ?? 0);
  } catch {
    return 0;
  }
}

// ---- portfolio: USDC + YES/NO balances for every market in the journal ----
export async function portfolio(wallet: string, markets: { market: string; name: string; status: string; resolution?: any }[]) {
  const user = parseWallet(wallet);
  const res = await connection.getParsedTokenAccountsByOwner(user, { programId: TOKEN_PROGRAM_ID });
  const bal = new Map<string, number>();
  for (const a of res.value) {
    const info: any = a.account.data.parsed?.info;
    if (!info) continue;
    bal.set(info.mint, (bal.get(info.mint) ?? 0) + Number(info.tokenAmount?.uiAmount ?? 0));
  }
  const positions = [];
  for (const m of markets) {
    const pda = new PublicKey(m.market);
    const yes = bal.get(client.yesMint(pda).toBase58()) ?? 0;
    const no = bal.get(client.noMint(pda).toBase58()) ?? 0;
    if (yes > 1e-6 || no > 1e-6) positions.push({ market: m.market, name: m.name, status: m.status, resolution: m.resolution?.side ?? null, yes, no });
  }
  const sol = await connection.getBalance(user);
  return { wallet: user.toBase58(), usdc: bal.get(cfg.usdcMint.toBase58()) ?? 0, sol: sol / LAMPORTS_PER_SOL, positions };
}

export async function sponsorStatus() {
  const sp = loadSponsor();
  if (!sp) return { enabled: false };
  const bal = await connection.getBalance(sp.publicKey);
  return { enabled: true, sponsor: sp.publicKey.toBase58(), sol: bal / LAMPORTS_PER_SOL, maxTradeUsdc: MAX_TRADE_USDC, reserveUsdc: await reserveUsdc() };
}
