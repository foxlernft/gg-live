/**
 * Fair-value keeper for live "NW lead @20:00" markets.
 *
 * Fair YES price = Φ(lead / (σ·√(game seconds left to the checkpoint))) — the same Gaussian model used
 * to seed the market. Every cycle, if the pool price is off by more than `band`, the keeper (market
 * creator) buys the cheap side just enough to bring the price back, capped per step and per market.
 * Its tokens are claimed with the LP seed at resolution, so its cost is the model's error, not the stake.
 */
import { estimateSwapOutput, i80f48ToNumber, priceFromReserves } from "@pm-amm/sdk/math";

export interface PoolView {
  ry: number;
  rn: number;
  lEff: number;
  unit: number; // 1e6 if reserves are in micro units, else 1
  price: number; // current YES price 0..1
}

export function poolView(acc: { reserveYes: any; reserveNo: any; lZero: any; endTs: any }, nowSec: number): PoolView {
  const ry = i80f48ToNumber(acc.reserveYes);
  const rn = i80f48ToNumber(acc.reserveNo);
  const remaining = Math.max(1, Number(acc.endTs.toString()) - nowSec);
  const lEff = i80f48ToNumber(acc.lZero) * Math.sqrt(remaining);
  const unit = ry + rn > 1e6 ? 1e6 : 1;
  return { ry, rn, lEff, unit, price: lEff > 0 ? priceFromReserves(ry, rn, lEff) : 0.5 };
}

/** YES price after buying `usdc` of `side` (2% fee taken first), per the off-chain pm-AMM math. */
export function priceAfterBuy(p: PoolView, side: "yes" | "no", usdc: number): number {
  return estimateSwapOutput(p.ry, p.rn, p.lEff, usdc * 0.98 * p.unit, side).priceAfter;
}

export interface KeeperStep {
  side: "yes" | "no";
  usdc: number;
  from: number;
  to: number; // expected YES price after the trade
  target: number;
}

/**
 * Smallest buy that moves the price to `target` (bisection), or null if already within `band`.
 * Aims 1/4 of the band short of the target so it never overshoots on model/rounding error.
 */
export function planKeeper(p: PoolView, target: number, band = 0.03, maxUsdc = 15, minUsdc = 0.5): KeeperStep | null {
  const diff = target - p.price;
  if (!Number.isFinite(diff) || Math.abs(diff) < band) return null;
  const side: "yes" | "no" = diff > 0 ? "yes" : "no";
  const aim = target - Math.sign(diff) * (band / 4);
  const reached = (u: number) => (side === "yes" ? priceAfterBuy(p, side, u) >= aim : priceAfterBuy(p, side, u) <= aim);
  let lo = 0;
  let hi = maxUsdc;
  if (!reached(hi)) lo = hi; // cap binds: take the full step
  else
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (reached(mid)) hi = mid;
      else lo = mid;
    }
  const usdc = Math.round(Math.max(lo === maxUsdc ? maxUsdc : hi, minUsdc) * 100) / 100;
  return { side, usdc, from: p.price, to: priceAfterBuy(p, side, usdc), target };
}
