/**
 * Devnet smoke test of the full market lifecycle (takes ~6 minutes):
 *   create 5-min market (+seed) -> buy YES for 10 mUSDC -> wait for expiry -> resolve YES -> claim
 */
import { PublicKey } from "@solana/web3.js";
import { mapAnchorError } from "@pm-amm/sdk";
import { cfg, loadKeypair } from "../src/config";
import { makeClient, txUrl, accountUrl, usdcBalance, sendMemo, quoteBuy } from "../src/chain";

const sleep = (s: number) => new Promise((r) => setTimeout(r, s * 1000));

async function main() {
  if (cfg.cluster !== "devnet") throw new Error("smoke test is devnet only");
  const kp = loadKeypair();
  const client = makeClient(kp);
  console.log(`authority ${kp.publicKey.toBase58()}  mUSDC=${await usdcBalance(client, kp.publicKey)}`);

  // 1. create
  const { marketPda, signature } = await client.send.createMarket({
    name: "GG smoke test: Radiant NW lead @20:00?",
    durationSecs: 360,
    initialPriceBps: 5500,
    depositUsdc: 100,
  });
  const market = new PublicKey(marketPda);
  console.log(`1 created  ${accountUrl(marketPda)}\n           ${txUrl(signature)}`);

  // 2. buy YES with 10 mUSDC (2% fee + 3% slippage handled by quoteBuy)
  const q = await quoteBuy(client, market, "yes", 10);
  console.log(`  quote: ~${q.expectedOut.toFixed(4)} YES, price ${(q.priceBefore * 100).toFixed(1)}% -> ${(q.priceAfter * 100).toFixed(1)}%`);
  let buySig: string;
  try {
    buySig = await client.send.swap(market, "usdcToYes", q.amountInMicro, q.minOutMicro);
  } catch (e) {
    console.log(`  swap with quote failed (${mapAnchorError(e)?.name ?? e}); retrying with minOut=1 to prove the path`);
    buySig = await client.send.swap(market, "usdcToYes", q.amountInMicro, 1);
  }
  const endTs = q.endTs;
  console.log(`2 bought   ${txUrl(buySig)}`);

  // 3. wait for expiry
  const wait = endTs - Math.floor(Date.now() / 1000) + 5;
  console.log(`3 waiting ${wait}s for expiry...`);
  await sleep(Math.max(wait, 0));

  // 4. resolve + receipt
  const resSig = await client.send.resolveMarket(market, "yes");
  console.log(`4 resolved ${txUrl(resSig)}`);
  const memoSig = await sendMemo(client, `gg-live smoke|market=${marketPda}|side=yes`);
  console.log(`  receipt  ${txUrl(memoSig)}`);

  // 5. claim
  const claimSig = await client.send.claimWinnings(market);
  console.log(`5 claimed  ${txUrl(claimSig)}`);
  console.log(`done. mUSDC=${await usdcBalance(client, kp.publicKey)}`);
}
main().catch((e) => { console.error(mapAnchorError(e) ?? e); process.exit(1); });
