import { createHash } from "crypto";
import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { PmAmmClient, solscanTxUrl, solscanAccountUrl, type Cluster } from "@pm-amm/sdk";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { estimateSwapOutput, i80f48ToNumber, priceFromReserves } from "@pm-amm/sdk/math";
import { cfg, PROGRAM_ID } from "./config";

export const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

export function makeConnection() {
  return new Connection(cfg.rpc, "confirmed");
}

export function makeClient(kp: Keypair) {
  const connection = makeConnection();
  const provider = new AnchorProvider(connection, new Wallet(kp), { commitment: "confirmed" });
  return PmAmmClient.fromProvider(provider, PROGRAM_ID, cfg.usdcMint);
}

export function makeReadOnlyClient() {
  return PmAmmClient.readOnly(makeConnection(), PROGRAM_ID, cfg.usdcMint);
}

export function sha256Hex(s: string) {
  return createHash("sha256").update(s).digest("hex");
}

/** Publish a short public note on-chain (SPL Memo). Used as the resolution receipt. */
export async function sendMemo(client: PmAmmClient, text: string): Promise<string> {
  const signer = client.walletPubkey();
  const ix = new TransactionInstruction({
    programId: MEMO_PROGRAM_ID,
    keys: [{ pubkey: signer, isSigner: true, isWritable: false }],
    data: Buffer.from(text, "utf8"),
  });
  const provider = client.requireProvider();
  return provider.sendAndConfirm(new Transaction().add(ix), []);
}

export async function usdcBalance(client: PmAmmClient, owner: PublicKey): Promise<number> {
  const ata = getAssociatedTokenAddressSync(cfg.usdcMint, owner);
  try {
    const b = await client.connection.getTokenAccountBalance(ata);
    return Number(b.value.uiAmount ?? 0);
  } catch {
    return 0;
  }
}

/**
 * Quote a buy (USDC -> YES/NO) with slippage, in raw 6-dp micro units for send.swap.
 * Applies the 2% swap fee (math.estimateSwapOutput is fee-unaware). Reserve units are detected
 * from magnitude (micro vs human) so the quote stays correct either way.
 */
export async function quoteBuy(client: PmAmmClient, market: PublicKey, side: "yes" | "no", usdc: number, slippage = 0.03) {
  const acc = await client.fetchMarket(market);
  if (!acc) throw new Error(`market ${market.toBase58()} not found`);
  const ry = i80f48ToNumber(acc.reserveYes);
  const rn = i80f48ToNumber(acc.reserveNo);
  const remaining = Math.max(1, Number(acc.endTs.toString()) - Math.floor(Date.now() / 1000));
  const lEff = i80f48ToNumber(acc.lZero) * Math.sqrt(remaining);
  const micro = ry + rn > 1e6; // seeded with >=1 USDC: micro units => millions
  const unit = micro ? 1e6 : 1;
  const est = estimateSwapOutput(ry, rn, lEff, usdc * 0.98 * unit, side);
  const outHuman = est.output / unit;
  return {
    amountInMicro: Math.round(usdc * 1e6),
    minOutMicro: Math.max(1, Math.floor(outHuman * (1 - slippage) * 1e6)),
    expectedOut: outHuman,
    priceBefore: priceFromReserves(ry, rn, lEff),
    priceAfter: est.priceAfter,
    endTs: Number(acc.endTs.toString()),
  };
}

const sc: Cluster = cfg.cluster === "devnet" ? "devnet" : "mainnet-beta";
export const txUrl = (sig: string) => solscanTxUrl(sig, sc);
export const accountUrl = (a: string) => solscanAccountUrl(a, sc);
