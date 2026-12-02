/** Devnet only: get test SOL (fees) and 1,000 mock USDC (faucet: 1 claim per wallet per hour). */
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { cfg, loadKeypair } from "../src/config";
import { makeConnection } from "../src/chain";

async function main() {
  if (cfg.cluster !== "devnet") throw new Error("faucet is devnet only");
  const kp = loadKeypair();
  const conn = makeConnection();
  const pk = kp.publicKey.toBase58();

  const sol = (await conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL;
  console.log(`SOL balance: ${sol}`);
  if (sol < 0.5) {
    try {
      const sig = await conn.requestAirdrop(kp.publicKey, 1 * LAMPORTS_PER_SOL);
      await conn.confirmTransaction(sig, "confirmed");
      console.log("airdropped 1 SOL");
    } catch (e) {
      console.log(`SOL airdrop failed (public faucet is often rate-limited). Use https://faucet.solana.com for ${pk}`);
    }
  }

  const res = await fetch("https://pm-amm-devnet.vercel.app/api/faucet", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ wallet: pk }),
  });
  console.log(`mUSDC faucet: HTTP ${res.status} ${await res.text()}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
