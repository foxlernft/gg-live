/** Move test USDC from the market authority to the sponsor's faucet reserve: npm run reserve -- 300 */
import fs from "fs";
import { Keypair, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { cfg } from "../src/config";
import { makeConnection } from "../src/chain";
import { loadSponsor, reserveUsdc } from "../src/tx";

(async () => {
  const amount = Number(process.argv[2] || 0);
  const sp = loadSponsor();
  if (!sp) throw new Error("no sponsor key; run npm run sponsor first");
  if (amount > 0) {
    const auth = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(cfg.keypairPath, "utf8"))));
    const from = getAssociatedTokenAddressSync(cfg.usdcMint, auth.publicKey);
    const to = getAssociatedTokenAddressSync(cfg.usdcMint, sp.publicKey);
    const tx = new Transaction().add(
      createAssociatedTokenAccountIdempotentInstruction(auth.publicKey, to, sp.publicKey, cfg.usdcMint),
      createTransferInstruction(from, to, auth.publicKey, Math.round(amount * 1e6)),
    );
    console.log("sent:", await sendAndConfirmTransaction(makeConnection(), tx, [auth]));
  }
  console.log(`faucet reserve: ${await reserveUsdc()} test USDC on ${sp.publicKey.toBase58()}`);
})().catch((e) => { console.error("FAIL", e.message); process.exit(1); });
