# GG Live — in-game esports markets on Solana

**The bookmaker's esports line, on-chain.** In-game Dota 2 markets — net-worth lead, first blood, Roshan, kill totals, first tower — priced by the [PREDICT pm-AMM](https://predict-pm-amm.dev) and settled automatically from live game data, with a verifiable on-chain receipt.

Built for the Solana **Perps & Prediction Markets** hackathon (December 2026). Runs on **devnet** with test USDC.

**Try it:** Telegram [@GGLiveSol_bot](https://t.me/GGLiveSol_bot) · web [live.gg-terminal.com](https://live.gg-terminal.com) · public stats [`/live-api/api/stats`](https://live.gg-terminal.com/live-api/api/stats)

Sign in with Telegram → tap **Get 1000 test USDC** → buy YES/NO on a live DreamLeague game. **No SOL, no seed phrase**: the wallet is created for you and every fee is sponsored.

> Русская версия: [README.ru.md](README.ru.md)

## Why

Bookmakers offer dozens of markets on every Dota 2 map. Polymarket and Kalshi mostly list one: who wins. Niche tier-2 matches and in-game events have no on-chain market at all — an order book would sit empty, and nobody settles hundreds of small markets by hand.

GG Live solves both sides:
- **Pricing without market makers** — the pm-AMM quotes a price on any market from a small seed.
- **Settlement without humans** — a resolver settles each market from game data and publishes a receipt anyone can verify.

## Why Solana

- **Markets live minutes, not months.** A live market opens around 3:00 game time and closes at 20:00. That only works on a chain where a trade confirms in about a second and costs a fraction of a cent — and where the AMM is a program anyone can call, not our server.
- **Hundreds of small markets.** Creating, re-pricing and settling a market per game is cheap enough on Solana that the bot does it for every DreamLeague map, with an SPL Memo receipt each time.
- **Users never touch SOL.** Solana lets a sponsor be the fee payer and rent payer of a transaction the user signs, so a Telegram user trades with an embedded wallet and zero SOL.
- **Positions are plain SPL tokens** in the user's own wallet: exportable to Phantom, claimable without us.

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

**What it enables for us:** one small seed (50 test USDC) gives a usable price on a market that lives 10–15 minutes, with no market maker online. A fair-value keeper (`src/keeper.ts`) re-quotes it from the live gold lead every 30 s, using the same Φ model, so the pool tracks the game instead of waiting for the next trader.

## Trading with zero SOL

The user's wallet is a Privy embedded Solana wallet created at Telegram sign-in. The server builds each buy / sell / claim transaction with a **gas sponsor** as fee payer and rent payer for any new token accounts, signs it as sponsor, and the user's wallet signs it in the app. The sponsor's signature covers the whole message, so nothing can be altered after it is built; `/api/tx/send` only accepts transactions the server built in the last 2 minutes. `minOutput` comes from an on-chain simulation of the exact swap, not an estimate. Cost to the sponsor: ~0.006 SOL per new user (3 token accounts), ~0.00002 SOL per trade.

## Settlement: never guessed

1. **Live snapshot** with game time inside [checkpoint, checkpoint + 60 s], or
2. **Match data** after the game (OpenDota: per-minute gold advantage, objectives, score), or
3. **One more 24 h window** with a replay parse requested from OpenDota, then **manual review**.

Markets that cannot be settled fairly are marked **void** and never get an invented result: the series was never played, or the map started while the market was still open. LP seed in a void market is withdrawn (it is not resolved, so the program allows it); a trader's position in a void market stays unresolved — the pm-AMM program has no refund path, which is fine on devnet and is the first thing to solve before real money.

Every resolution is followed by an SPL Memo:
`gg-live v1|<kind>|match=<id>|market=<pda>|side=<yes|no>|sha256=<hash of the evidence JSON>`.
The evidence itself is published in the journal / API, so anyone can recompute the hash and check it against the source data.

## Architecture

```
Valve Steam API (live) ─┐                          ┌─ pm-AMM program (Solana devnet)
OpenDota (post-match) ──┼─> bot (src/bot.ts) ──────┤   create · keep fair price · resolve · recover seed
Polymarket schedule ────┘    │                     └─ SPL Memo receipts
                             └─> journal + live snapshot ─> API (src/api.ts) ─┬─> Telegram Mini App / web (app/)
                                                     sponsored tx builder ────┘   Privy wallet signs
```

- `src/logic.ts` — market rules (pure functions, covered by tests)
- `src/keeper.ts` — fair-value keeper for live markets
- `src/feed/steam.ts` — live league games from Valve (net worth per hero → lead)
- `src/feed/opendota.ts`, `src/feed/schedule.ts` — post-match data, schedule and team matching
- `src/bot.ts` — open / link / snapshot / keep / resolve / recover seed
- `src/tx.ts` — sponsored buy / sell / claim transactions, faucet proxy, portfolio
- `src/api.ts` — API: markets with on-chain price, live games, history, stats, trading routes
- `src/tg.ts` — Telegram bot: profile texts, menu button, /start
- `app/` — Telegram Mini App (Vite + React, Privy)
- `scripts/smoke.ts`, `scripts/tx-e2e.ts` — on-chain end-to-end checks (market lifecycle; a 0-SOL user buys and sells)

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
- [x] Live data straight from Valve; tournament filter (currently DreamLeague Season 30)
- [x] Telegram Mini App: Telegram sign-in, embedded Solana wallet, buy / sell / claim with sponsored fees
- [x] Fair-value keeper for live markets
- [x] Public stats and leaderboard, counted from on-chain pm-AMM transactions
- [x] Test-USDC faucet with a fallback reserve (the shared pm-AMM devnet faucet has a daily cap)
- [ ] Opening prices from bookmaker consensus
- [ ] Mainnet

## Traction (devnet, live numbers)

Everything below is recomputed from on-chain transactions by the indexer (`src/indexer.ts`): live at [`/live-api/api/stats`](https://live.gg-terminal.com/live-api/api/stats) and [`/live-api/api/leaderboard`](https://live.gg-terminal.com/live-api/api/leaderboard). The bot's own transactions (market creation, keeper, settlement) are never counted as users.

As of December 6, 2026: **151 markets created and 138 settled automatically** with on-chain receipts, **5 traders, 12 trades, $295 volume** in test USDC — the first users came from a single social-media story, with no paid promotion.

## Built during the hackathon

Everything in this repository was written during the hackathon, starting December 1, 2026: the market bot, settlement and receipts, the keeper, the sponsored-transaction API, the Telegram bot and the Mini App. The author's earlier project, GG Terminal (a Polymarket esports terminal), shares no code with it; GG Live only reuses the idea of listing esports matches.

## Third-party components

- [PREDICT pm-AMM](https://predict-pm-amm.dev) program and `@pm-amm/sdk` — market creation, swaps, resolution
- [Privy](https://privy.io) — Telegram login and embedded Solana wallets
- Valve Steam Web API (`GetLiveLeagueGames`) — live game state
- [OpenDota API](https://docs.opendota.com) — post-match data and objectives for settlement
- Polymarket Gamma API — public match schedule
- [Helius](https://helius.dev) — Solana devnet RPC
- Solana web3.js, SPL Token, SPL Memo; Vite, React

## Risks we take seriously

Settlement is centralized (the market creator resolves) — hence the public evidence and receipts. Tier-2 match fixing and stream latency can hurt liquidity providers; seeds are small and markets close before outcomes can leak. The pm-AMM program is unaudited. Devnet only for now.

## License

MIT
