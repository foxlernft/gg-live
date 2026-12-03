/**
 * Create (once) the gas-sponsor wallet and top it up from the market authority.
 *   npm run sponsor            -> create + show balance
 *   npm run sponsor -- 1.5     -> also transfer 1.5 SOL authority -> sponsor
 * The sponsor only pays network fees and token-account rent for app users. Keep it small.
 */
import fs from "fs";
import path from "path";
import { Keypair, LAMPORTS_PER_SOL, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { cfg } from "../src/config";
import { makeConnection } from "../src/chain";
import { sponsorPath } from "../src/tx";

async function main() {
  if (!fs.existsSync(sponsorPath)) {
    fs.mkdirSync(path.dirname(sponsorPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(sponsorPath, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
    console.log(`created ${sponsorPath}`);
  }
  const sp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(sponsorPath, "utf8"))));
  const conn = makeConnection();
  const amount = Number(process.argv[2] || 0);
  if (amount > 0) {
    if (cfg.cluster !== "devnet" && amount > 0.5) throw new Error("mainnet: top up at most 0.5 SOL at a time");
    const auth = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(cfg.keypairPath, "utf8"))));
    const tx = new Transaction().add(
      SystemProgram.transfer({ fromPubkey: auth.publicKey, toPubkey: sp.publicKey, lamports: Math.round(amount * LAMPORTS_PER_SOL) }),
    );
    const sig = await sendAndConfirmTransaction(conn, tx, [auth]);
    console.log(`sent ${amount} SOL authority -> sponsor: ${sig}`);
  }
  console.log(`cluster: ${cfg.cluster}`);
  console.log(`sponsor: ${sp.publicKey.toBase58()}`);
  console.log(`balance: ${(await conn.getBalance(sp.publicKey)) / LAMPORTS_PER_SOL} SOL`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
