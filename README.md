# GG Live — in-game esports markets on Solana

**The bookmaker's esports line, on-chain.** In-game Dota 2 markets — net-worth lead, first blood, Roshan, kill totals, first tower — priced by the [PREDICT pm-AMM](https://predict-pm-amm.dev) and settled automatically from live game data, with a verifiable on-chain receipt.

Built for the Solana **Perps & Prediction Markets** hackathon (December 2026). Runs on **devnet** with test USDC.

> Русская версия: [README.ru.md](README.ru.md)

## Why

Bookmakers offer dozens of markets on every Dota 2 map. Polymarket and Kalshi mostly list one: who wins. Niche tier-2 matches and in-game events have no on-chain market at all — an order book would sit empty, and nobody settles hundreds of small markets by hand.

GG Live solves both sides:
- **Pricing without market makers** — the pm-AMM quotes a price on any market from a small seed.
- **Settlement without humans** — a resolver settles each market from game data and publishes a receipt anyone can verify.

## Markets

| Market | YES if | Type |
|---|---|---|
| `Dota: A vs B NW lead @20:00?` | Radiant leads in net worth at 20:00 game time | live |
| `M1 A v B: First blood A?` | team A draws first blood on map 1 | pre-match |
| `M1 A v B: Roshan before 20:00?` | Roshan is killed before 20:00 | pre-match |
| `M1 A v B: Kills over 50.5?` | total kills on map 1 > line | pre-match |
| `M1 A v B: First tower A?` | team A destroys the first tower | pre-match |

**Live markets** open early in a game. The opening price comes from the current gold lead with the same Gaussian model pm-AMM is built on:
`P = Φ(lead / (σ·√(seconds to checkpoint)))`, clamped to 10–90 %.
Trading closes ~60 s before the checkpoint can be reached: the game clock never runs faster than real time (pauses only delay it), so the outcome is unknown while the market is open.

**Pre-match markets** come from the public match schedule and close at the scheduled start. They are defined per **team**, not per side (sides are picked after the draft); when the game appears live, the bot links the market to the match id and records which side each team plays. If a game is seen running while its market was still open, the market goes to manual review instead of being auto-resolved.

## Why pm-AMM

Paradigm's pm-AMM ([paper](https://cn.paradigm.xyz/writing/pm-amm)) assumes "Gaussian score dynamics": the outcome depends on whether a random walk — the paper's example is the score difference in a basketball game — ends above a level at expiry. An in-game net-worth lead is exactly that process, so the AMM's invariant fits these markets almost 1:1. The dynamic version shrinks liquidity toward expiry, which is what a short in-game market needs. Compared with alternatives:
- **Order book** — empty on niche tier-2 markets; needs market makers we don't have.
- **Constant-product / LMSR** — loss to informed traders grows sharply near expiry; pm-AMM keeps it uniform.
- **Parimutuel** — no price before the event and no exit; pm-AMM lets users buy and sell any time.

## Settlement: never guessed

1. **Live snapshot** with game time inside [checkpoint, checkpoint + 60 s], or
2. **Match data** after the game (OpenDota: per-minute gold advantage, objectives, score), or
3. **Manual review** if no data arrives in 3 h.

Every resolution is followed by an SPL Memo:
`gg-live v1|<kind>|match=<id>|market=<pda>|side=<yes|no>|sha256=<hash of the evidence JSON>`.
The evidence itself is published in the journal / API, so anyone can recompute the hash and check it against the source data.

## Architecture

```
OpenDota /live ─┐                       ┌─ pm-AMM program (Solana devnet)
Polymarket      ├─> bot (src/bot.ts) ───┤   create · resolve · withdraw seed
schedule ───────┘    │                  └─ SPL Memo receipts
                     └─> data/<cluster>-journal.json ─> API (src/api.ts) ─> Telegram Mini App / web
```

- `src/logic.ts` — market rules (pure functions, covered by tests)
- `src/feed/opendota.ts`, `src/feed/schedule.ts` — data sources and team matching
- `src/bot.ts` — open / link / snapshot / resolve / recover seed
- `src/api.ts` — read-only API: `/api/markets` (with on-chain YES price), `/api/live`, `/api/stats`
- `scripts/smoke.ts` — full market lifecycle on devnet

## Run (devnet)

```bash
npm install
npm test                 # market-rule tests
npm run wallet           # creates the market authority key (keys/, git-ignored)
npm run faucet           # 1000 test USDC; get devnet SOL at faucet.solana.com
npm run smoke            # ~6 min: create → buy YES → expire → resolve → claim
npm run bot              # market bot
npm run api              # read-only API on 127.0.0.1:8787
```

Main settings (env): `GG_CLUSTER` (devnet|mainnet, mainnet also needs `GG_I_UNDERSTAND_REAL_MONEY=yes`), `GG_RPC_URL`, `GG_SEED_USDC`, `GG_MAX_OPEN_MARKETS`, `GG_MAX_SEED_TOTAL_USDC`, `GG_PRE`, `GG_KILLS_LINE`. Full list in `src/config.ts`.

## Status

- [x] Live and pre-match market bot with automatic settlement and on-chain receipts
- [x] Read-only API
- [ ] Telegram Mini App + web app (Privy embedded Solana wallet, sponsored fees)
- [ ] Fair-value keeper for live markets
- [ ] Opening prices from bookmaker consensus
- [ ] Public stats page

## Risks we take seriously

Settlement is centralized (the market creator resolves) — hence the public evidence and receipts. Tier-2 match fixing and stream latency can hurt liquidity providers; seeds are small and markets close before outcomes can leak. The pm-AMM program is unaudited. Devnet only for now.

## License

MIT
