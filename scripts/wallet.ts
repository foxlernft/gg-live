/** Create (once) and show the market authority wallet for the current cluster. */
import fs from "fs";
import path from "path";
import { Keypair } from "@solana/web3.js";
import { cfg } from "../src/config";

const p = cfg.keypairPath;
if (!fs.existsSync(p)) {
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  const kp = Keypair.generate();
  fs.writeFileSync(p, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  console.log(`created ${p}`);
}
const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p, "utf8"))));
console.log(`cluster:   ${cfg.cluster}`);
console.log(`authority: ${kp.publicKey.toBase58()}`);
console.log(`keyfile:   ${p}  (never share it, never commit it)`);
