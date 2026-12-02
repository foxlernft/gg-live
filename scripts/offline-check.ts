import { Keypair, PublicKey } from "@solana/web3.js";
import { makeReadOnlyClient, MEMO_PROGRAM_ID } from "../src/chain";
async function main() {
  const c = makeReadOnlyClient();
  const auth = Keypair.generate().publicKey;
  const ix = await c.ix.initializeMarket({ authority: auth, marketId: 123456, endTs: Math.floor(Date.now()/1000)+600, name: "Dota: A vs B NW lead @20:00?", initialPriceBps: 6200 });
  console.log("initializeMarket ix ok, program", ix.programId.toBase58(), "keys", ix.keys.length);
  const m = c.marketPda(123456);
  const r = await c.ix.resolveMarket({ signer: auth, market: m, side: "yes" });
  console.log("resolveMarket ix ok, keys", r.keys.length, "market", m.toBase58());
  console.log("memo program", MEMO_PROGRAM_ID.toBase58());
}
main().catch(e => { console.error("FAIL", e); process.exit(1); });
