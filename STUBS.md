# Remaining Stubs & Mock Data

Items that are not yet production-ready and need real implementations.

## Leaderboard (Mock Data)

**Files:** `src/routes/leaderboard.tsx`, `worker/index.ts`

- Frontend shows hardcoded preview entries (8 sample players per tab)
- Worker `/api/leaderboard` returns `{ status: "preview", entries: [] }`
- Subtle "Preview data" note at bottom of leaderboard page

**To make live:**

1. Index `game:settled` contract events via a Cloudflare Worker cron or Stellar Horizon streaming
2. Store aggregated stats (win rate, avg guesses, total earned) in Cloudflare KV or D1
3. Serve from `/api/leaderboard` with pagination and tab-specific sorting
4. Remove `PREVIEW_DATA` constant and preview note from `leaderboard.tsx`

## Signup / Airdrop Faucet

**Files:** `worker/index.ts`, `vite.config.ts`, `src/routes/index.tsx`, `src/lib/game-context.tsx`

- Faucet only works in dev mode (Vite middleware calls `stellar` CLI)
- Production worker returns 503 for `/api/signup`
- Auto-signup in `game-context.tsx` silently fails in production

**To make live:**

1. Deploy an admin service (separate worker or serverless function) with the admin secret key
2. Rate-limit by IP / wallet address
3. Consider replacing one-time airdrop with a faucet drip or quest-based token distribution
4. Update `/api/signup` in the production worker to proxy to the admin service
