/**
 * One-off: pull back what the bot still has in markets.
 *  - resolved markets: claim_lp_residuals, then claim_winnings
 *  - void markets (never resolved): withdraw_liquidity, then redeem_pair (YES+NO -> USDC)
 *   GG_CLUSTER=devnet npm run recover            (dry run: counts only)
 *   GG_CLUSTER=devnet npm run recover -- go
 * Stop the bot first (systemctl stop gg-live-bot) so both don't write the journal at once.
 */
import { PublicKey } from "@solana/web3.js";
import { BN } from "@anchor-lang/core";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { loadKeypair } from "../src/config";
import { makeClient, makeConnection, usdcBalance } from "../src/chain";
import { load, save } from "../src/store";

const go = process.argv[2] === "go";
const kp = loadKeypair();
const client = makeClient(kp);
const conn = makeConnection();
const bal = async (mint: PublicKey) => {
  try { return BigInt((await conn.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, kp.publicKey))).value.amount); } catch { return 0n; }
};
const short = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 80);

(async () => {
  const state = load();
  const ms = Object.values(state.markets).filter((m) => (m.status === "resolved" || m.status === "void") && !m.lp?.recoveredAt);
  console.log(`markets to recover: ${ms.filter((m) => m.status === "resolved").length} resolved, ${ms.filter((m) => m.status === "void").length} void`);
  const before = await usdcBalance(client, kp.publicKey);
  console.log(`bot USDC before: ${before}`);
  if (!go) return console.log("dry run — add `go` to execute");
  let ok = 0;
  for (const m of ms) {
    const market = new PublicKey(m.marketPda);
    m.lp = m.lp || {};
    const notes: string[] = [];
    if (m.status === "void") {
      try {
        const pos = await client.fetchLpPosition(market, kp.publicKey);
        const shares = pos ? new BN(pos.shares.toString()) : new BN(0);
        if (shares.gtn(0)) { m.lp.withdrawSig = await client.send.withdrawLiquidity(market, shares); notes.push("withdrawn"); }
      } catch (e) { notes.push(`withdraw: ${short(e)}`); }
      try {
        const y = await bal(client.yesMint(market)), n = await bal(client.noMint(market));
        const pair = y < n ? y : n;
        if (pair > 0n) { m.lp.redeemSig = await client.send.redeemPair(market, new BN(pair.toString())); notes.push("redeemed"); }
      } catch (e) { notes.push(`redeem: ${short(e)}`); }
    } else {
      try { m.lp.residualSig = await client.send.claimLpResiduals(market); notes.push("residuals"); } catch (e) { notes.push(`residuals: ${short(e)}`); }
      try { m.lp.claimSig = await client.send.claimWinnings(market); notes.push("claimed"); } catch (e) { notes.push(`claim: ${short(e)}`); }
    }
    m.lp.recoveredAt = Math.floor(Date.now() / 1000);
    save(state);
    if (notes.some((x) => !x.includes(":"))) ok++;
    console.log(`${m.status.padEnd(8)} ${m.name.slice(0, 50).padEnd(50)} ${notes.join(", ")}`);
  }
  const after = await usdcBalance(client, kp.publicKey);
  console.log(`\nbot USDC after: ${after}  (+${(after - before).toFixed(2)}), markets with something recovered: ${ok}`);
})().catch((e) => { console.error("FAIL", e); process.exit(1); });
