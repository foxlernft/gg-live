/**
 * Diagnose a failing market creation without sending anything:
 * prints balances, then SIMULATES the same instructions createMarket sends and prints program logs.
 *   npm run diag
 */
import { ComputeBudgetProgram, LAMPORTS_PER_SOL, Transaction } from "@solana/web3.js";
import { getMint } from "@solana/spl-token";
import { cfg, loadKeypair, PROGRAM_ID } from "../src/config";
import { makeClient, usdcBalance } from "../src/chain";

async function simulate(label: string, client: ReturnType<typeof makeClient>, ixs: any[]) {
  const kp = loadKeypair();
  const tx = new Transaction().add(...ixs);
  tx.feePayer = kp.publicKey;
  tx.recentBlockhash = (await client.connection.getLatestBlockhash()).blockhash;
  tx.sign(kp);
  const r = await client.connection.simulateTransaction(tx);
  console.log(`\n=== ${label}: ${r.value.err ? "FAIL " + JSON.stringify(r.value.err) : "OK"} (CU ${r.value.unitsConsumed ?? "?"})`);
  for (const l of r.value.logs ?? []) console.log("  " + l);
}

async function main() {
  const kp = loadKeypair();
  const client = makeClient(kp);
  const conn = client.connection;
  console.log(`cluster ${cfg.cluster}  rpc ${cfg.rpc}`);
  console.log(`authority ${kp.publicKey.toBase58()}`);
  console.log(`SOL   ${(await conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL}`);
  console.log(`USDC  ${await usdcBalance(client, kp.publicKey)}  (mint ${cfg.usdcMint.toBase58()})`);
  const mintInfo = await getMint(conn, cfg.usdcMint).catch((e) => { console.log("mint error:", e.message); return null; });
  const prog = await conn.getAccountInfo(PROGRAM_ID);
  console.log(`program ${PROGRAM_ID.toBase58()} ${prog ? "found, executable=" + prog.executable : "NOT FOUND on this cluster"}`);

  const marketId = Math.floor(Math.random() * 2 ** 40);
  const market = client.marketPda(marketId);
  const endTs = Math.floor(Date.now() / 1000) + 600;
  const cu = ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 });
  const init = await client.ix.initializeMarket({ authority: kp.publicKey, marketId, endTs, name: "GG diag", initialPriceBps: 5500, collateralMint: cfg.usdcMint });
  await simulate("initializeMarket only", client, [cu, init]);

  if (mintInfo) {
    const dep = await client.ix.depositLiquidity({ signer: kp.publicKey, market, amount: (10 * 10 ** mintInfo.decimals) as any, collateralMint: cfg.usdcMint });
    await simulate("initializeMarket + depositLiquidity(10)", client, [cu, init, dep]);
  }
}
main().catch((e) => { console.error("diag error:", e); process.exit(1); });
