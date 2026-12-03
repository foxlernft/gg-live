/**
 * End-to-end check of sponsored trading against the running API, as a brand-new user with 0 SOL:
 * faucet mUSDC -> buy YES for 5 USDC -> portfolio -> sell half back.
 *   GG_CLUSTER=devnet npm run tx-e2e            (API must be running on 127.0.0.1:GG_API_PORT)
 */
import { Keypair, Transaction } from "@solana/web3.js";

const API = `http://127.0.0.1:${process.env.GG_API_PORT || 8787}/api`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(path: string, body?: unknown) {
  const r = await fetch(API + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const j: any = await r.json();
  if (!r.ok) throw new Error(`${path}: ${r.status} ${j.error}`);
  return j;
}

async function signAndSend(user: Keypair, b64: string) {
  const tx = Transaction.from(Buffer.from(b64, "base64"));
  tx.partialSign(user); // in the app this is the Privy wallet's signTransaction
  return call("/tx/send", { tx: tx.serialize().toString("base64") });
}

async function main() {
  const user = Keypair.generate();
  const wallet = user.publicKey.toBase58();
  console.log("sponsor:", await call("/sponsor"));
  console.log("new user:", wallet);

  console.log("faucet:", (await call("/faucet", { wallet })).ok);
  let pf = await call(`/portfolio/${wallet}`);
  for (let i = 0; i < 10 && pf.usdc < 5; i++) {
    await sleep(3000);
    pf = await call(`/portfolio/${wallet}`);
  }
  console.log(`balance: ${pf.usdc} mUSDC, ${pf.sol} SOL`);

  const { markets } = await call("/markets");
  const now = Date.now() / 1000;
  const m = markets.find((x: any) => x.status === "open" && (x.trading_closes_at ?? now + 999) > now + 120);
  if (!m) throw new Error("no open market to trade");
  console.log("market:", m.name, m.market);

  const buy = await call("/tx/buy", { wallet, market: m.market, side: "yes", usdc: 5 });
  console.log("quote:", buy.quote);
  console.log("buy tx:", (await signAndSend(user, buy.tx)).signature);

  await sleep(4000);
  pf = await call(`/portfolio/${wallet}`);
  const pos = pf.positions.find((p: any) => p.market === m.market);
  console.log("position:", pos, "usdc:", pf.usdc, "sol:", pf.sol);
  if (!pos?.yes) throw new Error("no YES shares after buy");

  const sell = await call("/tx/sell", { wallet, market: m.market, side: "yes", shares: Math.floor((pos.yes / 2) * 1e4) / 1e4 });
  console.log("sell quote:", sell.quote);
  console.log("sell tx:", (await signAndSend(user, sell.tx)).signature);
  await sleep(4000);
  pf = await call(`/portfolio/${wallet}`);
  console.log("after sell:", pf.usdc, "mUSDC,", pf.positions, "SOL still", pf.sol);
  console.log("OK — user traded with 0 SOL");
}
main().catch((e) => {
  console.error("FAIL", e.message);
  process.exit(1);
});
