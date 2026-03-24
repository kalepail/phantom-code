# PhantomCode — Product & Technical Specification

> **Version:** 3.2 — Updated to match forward-only round flow
> **Date:** March 24, 2026
> **Status:** Active development

---

## Table of Contents

1. [Overview](#1-overview)
2. [Goals](#2-goals)
3. [Anti-Goals](#3-anti-goals)
4. [Game Mechanics](#4-game-mechanics)
5. [Difficulty and Payouts](#5-difficulty-and-payouts)
6. [PHANTOM Token and Accounting](#6-phantom-token-and-accounting)
7. [Provably Fair Randomness](#7-provably-fair-randomness)
8. [Why Noir Is Required](#8-why-noir-is-required)
9. [Noir Circuit Specification](#9-noir-circuit-specification)
10. [Soroban Contract Specification](#10-soroban-contract-specification)
11. [Frontend Architecture](#11-frontend-architecture)
12. [Cloudflare Backend](#12-cloudflare-backend)
13. [Smart Account Kit Integration](#13-smart-account-kit-integration)
14. [Security Model](#14-security-model)
15. [Implementation Phases](#15-implementation-phases)
16. [References and Links](#16-references-and-links)

---

## 1. Overview

**PhantomCode** is a single-player, Mastermind-style code-cracking game on the Stellar blockchain.

- **4-digit codes**, digits **0–9** (10,000 possible combinations).
- Per-position feedback identical to Mastermind: Seal (right digit, right place), Echo (right digit, wrong place), Miss.
- **No human code setter.** No fixed secret that any party must hold for the entire game.
- The code is **emergent**: freshly generated from verifiable RNG each round, then constrained so it **never contradicts any prior feedback**.
- Players wager **PHANTOM** tokens. Winners earn their wager back plus a multiplier. Losers forfeit their wager to the game contract.
- Difficulty is controlled solely by the **number of guesses allowed**: 5, 7, or 10.
- Each round is a forward-only two-step lifecycle: player submits `commit_guess`, then a resolver-owned `resolve_round` finalizes entropy on a later ledger. A full game uses **2N+2 on-chain transactions**: 1 `start_game` + N `commit_guess` + N `resolve_round` + 1 `settle_game`.

### Stack Summary

| Layer                            | Technology                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------- |
| On-chain game logic + accounting | Stellar Soroban (Rust)                                                          |
| Token                            | PHANTOM — Stellar Asset with SAC wrapper                                        |
| ZK proofs                        | Noir circuits, UltraHonk backend, single flat circuit (up to 10 rounds)         |
| On-chain proof verification      | Soroban UltraHonk verifier contract                                             |
| Frontend                         | React + TanStack Query + TanStack Router, Vite (oxc/voidzero), Cloudflare Pages |
| Wallets                          | Smart Account Kit (passkey-based smart wallets)                                 |
| Tx relay                         | OZ Channels (gasless transaction relay) + Launchtube (fallback)                 |
| Backend                          | Cloudflare Workers (signup, leaderboard cache, analytics)                       |

---

## 2. Goals

- A fun, engaging deduction game with Mastermind-like per-round feedback that **never lies**.
- Fully playable against the machine with only first-party infrastructure: Soroban contracts, the player's browser, and a resolver service we operate.
- Provably fair ordering: per-round entropy is sealed only after the player's guess commitment is finalized and a later ledger resolves the round.
- Real ZK value: Noir proves honest feedback computation, constraint consistency, and outcome correctness. A single flat proof covering all rounds is verified once at settlement.
- Simple token economy: PHANTOM points, 1,000 on signup, wager-to-play, earn-on-win.
- Deployable with Soroban contracts, Noir circuits, a Cloudflare-hosted frontend/backend including the resolver, and Stellar smart wallets. No external randomness oracle, no MPC.

---

## 3. Anti-Goals

- **Not a two-player game.** There is no human code setter. The machine is the opponent.
- **Not a casino.** PhantomCode is a skill-based deduction game with a house edge derived from mathematical difficulty, not rigged odds.
- **No hidden complexity.** No MPC networks, no external oracle services, no off-chain databases for authoritative game state. The only off-chain gameplay service is the resolver that submits `resolve_round`.
- **No speculative token.** PHANTOM is an in-game point. No external liquidity, no exchange listing, no staking yield. Earned by playing, spent by playing.
- **No fake ZK claims.** Noir is used because the contract never computes game logic — the ZK proof is the sole proof of honest gameplay (feedback correctness, constraint consistency, outcome). The spec is honest about exactly what ZK provides and what it doesn't.
- **No perturbation rates or hidden difficulty knobs.** Difficulty is controlled by one transparent parameter: the number of guesses you get.

---

## 4. Game Mechanics

### 4.1 Code and Feedback

| Parameter   | Value                                         |
| ----------- | --------------------------------------------- |
| Code length | 4 positions                                   |
| Digit range | 0–9                                           |
| Code space  | 10,000 possible codes                         |
| Feedback    | Per-position: Seal (🟢), Echo (🟡), Miss (⬛) |

**Feedback definitions:**

- **Seal (🟢):** This digit is correct AND in the correct position. That position-digit pair is **permanently locked** for the rest of the game.
- **Echo (🟡):** This digit exists somewhere in the code, but not at this position. The digit is **confirmed present** and must remain in the code for all future rounds.
- **Miss (⬛):** This digit does not appear at this position. If a digit has **only ever been Miss** (never Echo or Seal across all rounds), it is treated as **globally absent** from the code for all future rounds.

### 4.2 Hard Constraint Model (No Lies, Ever)

The feedback from every round creates permanent constraints that all future codes must satisfy. This is the core invariant that prevents the "told 0 wasn't in the code but then it was" problem.

**Constraint types accumulated across all rounds:**

- **Locked positions:** `position i = digit d` (from any Seal). The code must have digit `d` at position `i` forever.
- **Confirmed-present digits:** `digit d exists somewhere` (from any Echo or Seal). The code must contain `d` at least once.
- **Globally forbidden digits:** `digit d is nowhere in the code` (if `d` has only ever appeared as Miss across all rounds, never as Echo or Seal).
- **Forbidden position-digit pairs:** `digit d cannot be at position i` (from specific Miss or Echo feedback at that position).

**Constraint enforcement rule:** When generating a new round's code, the algorithm must produce a code such that if you recompute feedback for **every prior guess** against the new code, you get **exactly the same feedback** that was given for that guess. This is the strongest possible consistency guarantee — not just aggregate counts, but per-position accuracy.

### 4.3 Emergent Code Generation

There is no single fixed secret code. Each round:

1. **Player commits guess hash on-chain** (`guess_hash = Poseidon2(g0, g1, g2, g3)`) via `commit_guess`.
2. **Commit is sealed and waits at least one later ledger** before the round can be resolved.
3. **Resolver submits `resolve_round`** on a later ledger, which generates and stores the round entropy on-chain.
4. **Player derives code locally** from the resolved round entropy using a deterministic three-phase algorithm:
   - **Phase 0:** Copy locked positions (from prior Seals).
   - **Phase 1:** Place confirmed-present digits at valid unlocked positions (using Poseidon2-derived selection).
   - **Phase 2:** Fill remaining positions with allowed digits (not globally forbidden, not position-forbidden).
5. **Compute feedback** for the current guess against the derived code.
6. **Update constraints** based on new feedback.

**From the player's perspective:** The game is indistinguishable from playing against a fixed code. You learn things, those things stay true, and you progressively narrow the answer. Under the hood, the code may change in unlocked positions between rounds, but never in a way that contradicts anything you've been told.

### 4.4 Win and Loss Conditions

- **Win:** All 4 positions are Seals in a single round (you guessed the current phantom code exactly). The game ends immediately.
- **Loss:** All guesses used (5, 7, or 10 depending on tier) without achieving a full Seal. The game ends.
- **Abandon:** Unplayed games may be closed after timeout with a fee. Once a round has been committed, timeout resolution should not refund the wager; in-progress abandoned games resolve as losses.

---

## 5. Difficulty and Payouts

### 5.1 Difficulty Definition

Difficulty is controlled by a single transparent parameter: **number of guesses allowed**.

The code space (10,000) is identical across all tiers. Fewer guesses = harder.

| Tier         | Max Guesses | Difficulty Factor | Profile               |
| ------------ | ----------- | ----------------- | --------------------- |
| **Novice**   | 10          | Low               | Generous, casual play |
| **Standard** | 7           | Medium            | Balanced, baseline    |
| **Expert**   | 5           | High              | Tight, high-skill     |

### 5.2 Fixed Wagers

Each tier has a **fixed wager** in PHANTOM (not a range):

| Tier     | Wager       | Base Multiplier |
| -------- | ----------- | --------------- |
| Novice   | 10 PHANTOM  | 2×              |
| Standard | 50 PHANTOM  | 5×              |
| Expert   | 200 PHANTOM | 10×             |

Base multiplier is the payout factor applied when the player wins using all allowed guesses (worst-case win). Using fewer guesses adds a bonus on top.

### 5.3 Unused-Guess Bonus

Each unused guess adds **+10%** of the base payout as a bonus:

```
base_payout = wager × multiplier
bonus = base_payout × 0.1 × unused_guesses
final_payout = base_payout + bonus
```

Where `unused_guesses = max_guesses - guesses_used`.

**Examples for Expert tier (5 guesses, 200 PHANTOM wager, 10× multiplier):**

| Guesses Used | Unused | Bonus | Final Payout        |
| ------------ | ------ | ----- | ------------------- |
| 1            | 4      | +40%  | 2,800               |
| 2            | 3      | +30%  | 2,600               |
| 3            | 2      | +20%  | 2,400               |
| 4            | 1      | +10%  | 2,200               |
| 5            | 0      | +0%   | 2,000               |
| Loss         | —      | —     | 0 (wager forfeited) |

There is no speed bonus. Payout depends solely on the number of guesses used.

### 5.4 Final Payout Formula

```
final_payout = wager × multiplier × (1 + 0.1 × unused_guesses)
net_profit = final_payout - wager
```

The player receives `final_payout` on win, which includes the original wager. The design assumes direct accounting with no reserve pool or payout-cap subsystem.

---

## 6. PHANTOM Token and Accounting

### 6.1 Token Specification

| Property     | Value                                                                      |
| ------------ | -------------------------------------------------------------------------- |
| Name         | PHANTOM                                                                    |
| Type         | Stellar Asset (classic issuance) with Stellar Asset Contract (SAC) wrapper |
| Decimals     | 7 (Stellar default)                                                        |
| Issuer       | Dedicated Stellar issuer account (locked after setup)                      |
| SAC Admin    | `phantom_game` contract address (for mint/burn operations)                 |
| Supply model | Inflationary from signups, deflationary from losses                        |

Reference: [Stellar Asset Contract docs](https://developers.stellar.org/docs/tokens/stellar-asset-contract), [Custom SAC Admin guide](https://developers.stellar.org/docs/build/guides/tokens/custom-sac-admin).

### 6.2 Signup Bonus

- New player creates a passkey smart wallet via Smart Account Kit.
- Cloudflare Worker verifies the wallet is new (queries contract for `Stats[player].signup_claimed`).
- Worker calls a rate-limited admin endpoint that triggers `phantom_game.signup_bonus(player)`.
- Contract mints **1,000 PHANTOM** to the player's wallet via SAC.
- Hard limit: one bonus per contract address (enforced on-chain). Soft limit: IP/device rate limiting in the Worker.

### 6.3 Contract Accounting

Current design uses direct contract-side accounting.

**Token flows:**

- Player win payouts, minted on settlement.
- Refunds for unplayed abandoned games after timeout.
- Timed-out in-progress games resolve as losses with no refund.

**What is not enforced today:**

- No single-game payout-cap subsystem.
- No active risk-reservation tracking.
- No tier disabling based on reserve thresholds.
- No LP / external deposit / yield-farming model.

---

## 7. Provably Fair Randomness

### 7.1 The Problem

Neither the player nor the blockchain should be able to predict or bias the game's randomness.

### 7.2 Per-Round Commit Then Delayed Resolve

Fairness is achieved through **temporal ordering across separate transactions**: the player commits their guess before the round can be resolved, and entropy is only generated during a later `resolve_round`. There is no combined seed, no client seed, and no server seed. Each round is an independent commit-then-resolve cycle.

**Step 1 — Player commits guess hash (via `commit_guess` TX):**

- Player computes `guess_hash = Poseidon2(g0, g1, g2, g3)` locally.
- Player submits `guess_hash` on-chain. The actual guess digits are not revealed.
- The round enters a committed state and cannot be rewritten or replaced.

**Step 2 — Wait for a later ledger:**

- `resolve_round` is not allowed in the same transaction as `commit_guess`.
- Operationally, the UX should treat this as roughly one transaction to commit, a short ledger wait, then one transaction to resolve.

**Step 3 — Resolver finalizes the round (via `resolve_round` TX):**

- A resolver-owned transaction calls `resolve_round(game_id)`.
- Contract generates `entropy: u64 = env.prng().gen()` using Soroban's ChaCha20 PRNG (seeded from network consensus data).
- Contract stores both `guess_hash` and `entropy` in `RoundData` for this round.
- Entropy becomes readable from on-chain state after resolution.

**Step 4 — Player derives code locally:**

- Player uses `entropy` + accumulated constraint state to deterministically derive the round's phantom code (three-phase algorithm: locked positions, confirmed digits, remaining fill).
- Player computes feedback locally and updates constraints.

**Why this is fair:**

- The player cannot predict entropy before committing: it does not exist until `env.prng().gen()` executes during the later `resolve_round` transaction, after the guess hash is already recorded.
- The player cannot change their guess after seeing entropy: the guess hash is already committed on-chain. The ZK circuit enforces that the actual guess digits match the committed hash.
- Entropy is public on-chain (stored in `RoundData`) only after round resolution, which is harmless because the committed guess is already locked.
- Validator manipulation of the PRNG is theoretically possible but economically irrational for game-sized stakes.

Reference: [Soroban PRNG module](https://docs.rs/soroban-sdk/latest/soroban_sdk/prng/index.html), [Provably Fair Randomness (Chainlink)](https://chain.link/article/provably-fair-randomness).

---

## 8. Why Noir Is Required

### 8.1 Soroban State Is Public

All Soroban contract storage (`CONTRACT_DATA` ledger entries) is readable by anyone via the `getLedgerEntries` RPC endpoint. There is no "private" storage in Soroban.

Reference: [getLedgerEntries](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries), [Soroban Storage docs](https://soroban.stellar.org/docs/soroban-internals/persisting-data).

### 8.2 The Attack Without Noir

If the contract computed game logic on-chain (feedback, constraints, win/loss):

1. All game computation would need to happen in Soroban, consuming prohibitive resources per round.
2. A player could claim false feedback (e.g., reporting a Miss as a Seal) since the contract would have no way to verify locally-computed results without replaying the entire game.
3. Without a proof, the contract would need to store and verify all intermediate game state, dramatically increasing on-chain costs.

With Noir, the contract delegates all game logic to the player's browser and verifies a single proof at settlement.

### 8.3 What Noir Provides

| Capability                       | Why It Matters                                                                                                                                                                                                                                 |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Honest feedback verification** | The circuit proves all feedback was correctly computed from the per-round entropy and constraint model. The contract trusts the proof, not the player's claim.                                                                                 |
| **Constraint consistency**       | The circuit enforces that constraints accumulate correctly across rounds — locked positions stay locked, confirmed digits remain present, forbidden digits stay excluded. A player cannot selectively ignore constraints to gain an advantage. |
| **Outcome verification**         | The circuit proves the `won` flag matches actual gameplay: `won == true` if and only if some round achieved all 4 Seals.                                                                                                                       |
| **Proof compression**            | All rounds (up to 10) are verified in a single flat circuit. The contract verifies one UltraHonk proof at settlement instead of replaying game logic on-chain.                                                                                 |
| **Guess integrity**              | The circuit verifies that each round's actual guess digits hash to the `guess_hash` that was committed on-chain, preventing the player from retroactively changing their guess after later round resolution.                                   |

**Note:** Entropy is public on-chain (stored in `RoundData`) and does not need to be hidden. The security mechanism is strict ordering: committed guess first, later round resolution second.

### 8.4 What Noir Does NOT Protect Against

- **A player who derives the code after resolution:** This is by design. Once `resolve_round` stores the round entropy, the player CAN derive the current round's code locally — but their guess is already committed on-chain and cannot be changed. This is not a vulnerability; it is the intended architecture.
- **A player who uses a bot to play optimally:** This is fine. The difficulty tiers are calibrated to produce a house edge even against optimal play.
- **A player who abandons unfavorable games:** After seeing early feedback, a player could abandon games that look unwinnable. Current implementation only refunds games with `rounds_played == 0`; once any guess has been submitted, timeout resolution settles the game as a loss with no refund.

### 8.5 Browser-Side Proof Generation

Noir proofs are generated inline on the main thread in the player's browser using:

- `@noir-lang/noir_js` for witness generation from circuit bytecode.
- `@aztec/bb.js` (Barretenberg WASM) for UltraHonk proving with `keccak: true` for Soroban verifier compatibility.

Proof generation runs inline (not in a web worker) because bb.js WASM threading does not work reliably inside web workers. This matches the approach used by reference Noir-on-Stellar projects.

Reference: [Noir browser tutorial](https://noir-lang.org/docs/tutorials/noirjs_app), [bb.js browser guide](https://barretenberg.aztec.network/docs/nightly/how_to_guides/on-the-browser/).

A single proof covering all rounds is generated after the game ends, then submitted with `settle_game`.

---

## 9. Noir Circuit Specification

### 9.1 Circuit Purpose

Prove that the entire game history (all guesses, all feedback, win/loss outcome) was correctly derived from the per-round on-chain entropies and the hard constraint model. The circuit is a single flat loop over all rounds (up to `MAX_ROUNDS = 10`) — no recursion.

### 9.2 Public Inputs (Constructed by Contract from On-Chain Data)

The contract constructs public inputs from stored `RoundData` at settlement time — the player does not supply them directly. This prevents tampering.

| Input              | Type              | Description                                                                                                      |
| ------------------ | ----------------- | ---------------------------------------------------------------------------------------------------------------- |
| `guess_hashes`     | `pub [Field; 10]` | Poseidon2 hashes of each round's guess digits, from on-chain `RoundData`. Padded with zeros for inactive rounds. |
| `round_entropies`  | `pub [Field; 10]` | Per-round entropy values from resolved on-chain `RoundData`. Padded with zeros for inactive rounds.              |
| `num_rounds`       | `pub u8`          | Rounds actually played (must match `game.rounds_played`).                                                        |
| `won`              | `pub bool`        | Whether the player cracked the code.                                                                             |
| `tier_max_guesses` | `pub u8`          | 5, 7, or 10 (from tier config).                                                                                  |

### 9.3 Private Inputs (Player's Browser Only)

| Input        | Type              | Description                                                                                                    |
| ------------ | ----------------- | -------------------------------------------------------------------------------------------------------------- |
| `guesses`    | `[[u8; 4]; 10]`   | Actual guess digits for each round. The circuit hashes these and asserts they match the public `guess_hashes`. |
| `seal_flags` | `[[bool; 4]; 10]` | Per-position Seal flags for each round (computed locally by the player).                                       |
| `echo_flags` | `[[bool; 4]; 10]` | Per-position Echo flags for each round (computed locally by the player).                                       |

### 9.4 Circuit Logic

The circuit is a single `main` function that loops over all `MAX_ROUNDS` (10) rounds. Active rounds (`r < num_rounds`) are fully verified; inactive rounds are asserted to have zero-valued inputs.

1. **Bounds checks:**
   - Assert `1 <= num_rounds <= tier_max_guesses`.
   - Assert `tier_max_guesses ∈ {5, 7, 10}`.
   - Assert all active guess digits are in range 0–9.

2. **Game replay:** For each active round `r`:
   - **Guess hash verification:** Compute `Poseidon2(guesses[r][0..3])` and assert it equals `guess_hashes[r]`. This binds the private guess to the on-chain commitment.
   - **Code derivation:** Call `generate_constrained_code(round_entropies[r], constraints...)` using the deterministic three-phase algorithm (Phase 0: locked positions; Phase 1: confirmed-present digit placement; Phase 2: remaining fill with allowed digits). No resampling.
   - **Feedback computation:** Compute per-position Seal/Echo/Miss for `guesses[r]` against the derived code (two-pass: exact matches first, then displaced matches).
   - **Feedback verification:** Assert computed seals/echoes match `seal_flags[r]` and `echo_flags[r]`.
   - **Win detection:** Track whether any round achieves all 4 Seals.
   - **Constraint accumulation:** Update locked positions, confirmed digits, ever-positive digits, forbidden position-digit pairs, and guessed-digit tracking.

3. **Inactive round enforcement:** For rounds `r >= num_rounds`, assert `guess_hashes[r] == 0`, `round_entropies[r] == 0`, and all flags are false.

4. **Outcome verification:** Assert `won == any_round_all_seals`.

### 9.5 Circuit Architecture (Flat, Non-Recursive)

The current circuit is a **single flat loop** over all rounds (up to `MAX_ROUNDS = 10`). There is no recursive proof chaining. The entire game is proven in one circuit execution:

- All round data (guess hashes, entropies, guesses, feedback) is passed as fixed-size arrays padded with zeros for unused rounds.
- One proof is generated after the game ends, covering all rounds.
- One UltraHonk verification on-chain at settlement.

**Future optimization:** Recursive proof chaining (per-round incremental proofs) may be added to reduce peak memory usage and enable progressive proving during gameplay. This is not implemented in the current version.

Reference: [Noir Recursive Proofs](https://noir-lang.org/docs/noir/standard_library/recursion), [How to Use Recursion in NoirJS](https://noir-lang.org/docs/dev/how_to/how-to-recursion).

### 9.6 Estimated Circuit Size

| Component                                   | Constraints (est.) |
| ------------------------------------------- | ------------------ |
| Poseidon2 guess hash verification (×10)     | ~2,400             |
| Per-round constrained code generation (×10) | ~5,000             |
| Per-round feedback computation (×10)        | ~3,000             |
| Constraint accumulation (×10)               | ~2,000             |
| Bounds checks + outcome verification        | ~500               |
| **Total**                                   | **~13,000**        |

This is well within Noir/UltraHonk's capability for browser-side proving and Soroban's verification budget. No recursive verification overhead in the current implementation.

---

## 10. Soroban Contract Specification

### 10.1 Contracts to Deploy

| Contract             | Purpose                                           |
| -------------------- | ------------------------------------------------- |
| `phantom_game`       | Game lifecycle, PHANTOM admin, config, accounting |
| `ultrahonk_verifier` | On-chain Noir proof verification (deployed once)  |
| `PHANTOM SAC`        | Stellar Asset Contract instance for PHANTOM token |

Reference: [UltraHonk Verifier on Soroban](https://jamesbachini.com/noir-on-stellar/), [Milestone docs](https://hackmd.io/@indextree/rJPW3jU6lx).

### 10.2 `phantom_game` Interface

#### Game Lifecycle

**`__constructor(config) → ()`**

- Deploy-time initialization of admin, token, verifier, tier config, timeout, and payout settings.
- There is no post-deploy `initialize` flow in the forward spec.

**`start_game(player, tier, wager) → game_id`**

- Verify `tier` is valid (max_guesses ∈ {5, 7, 10}).
- Verify `wager` matches the tier's fixed wager.
- Transfer `wager` PHANTOM from player to contract via SAC.
- Store game record (player, tier, wager, max_guesses, rounds_played=0, settled=false, no unresolved round).
- Return `game_id`.

**`commit_guess(game_id, guess_hash) → round_index`**

- Fetch game record; verify caller is the game's player.
- Verify game is not settled, rounds_played < max_guesses, and there is no unresolved committed round.
- Store round commitment data for the next round index.
- Mark the game as having an unresolved committed round.
- Return the committed round index.

**`resolve_round(game_id) → entropy`**

- Fetch game record; verify there is an unresolved committed round.
- Verify resolution happens after commitment, not in the same transaction path as `commit_guess`.
- Generate `entropy: u64 = env.prng().gen()`.
- Finalize `RoundData { guess_hash, entropy }` for the committed round.
- Clear the unresolved-round flag.
- Increment `game.rounds_played`.
- Return `entropy`.

**`settle_game(game_id, proof, won, num_rounds) → ()`**

- Fetch game record; verify caller is the game's player.
- Verify `num_rounds` matches `game.rounds_played`.
- **Construct public inputs from on-chain data** (not from caller): read resolved `guess_hash` and `entropy` from stored `RoundData` for each round, serialize as 23 × 32-byte Fields (10 guess_hashes + 10 round_entropies + num_rounds + won + tier_max_guesses).
- Call `ultrahonk_verifier.verify_proof(public_inputs, proof)`.
- If `won`:
  - Compute net profit using payout formula (base multiplier + unused-guess bonus).
  - Mint `wager + net_profit` to player.
- If not `won`:
  - Wager stays burned; nothing is minted back.
- Mark game settled. Update player stats. Emit event.

**`refund_abandoned(game_id) → ()`**

- Verify caller is the game's player.
- Verify game is not settled and the timeout is measured from the latest relevant action or unresolved-round timestamp, not from game creation.
- If `rounds_played == 0`: mint `wager - abandonment_fee` back to player and mark the game settled.
- If `rounds_played > 0`: mark the game settled as a loss and mint nothing back.

#### Token and Accounting

**`signup_bonus(player) → ()`**

- Verify `Stats[player].signup_claimed == false`.
- Mint 1,000 PHANTOM to player via SAC.
- Set `signup_claimed = true`.

#### Read-Only Views

- `get_game(game_id) → Game` (player, tier, wager, max_guesses, rounds_played, settled, unresolved round metadata)
- `get_round(game_id, round_index) → RoundData` (guess_hash, entropy)
- `get_stats(player) → Stats` (games_played, wins, total_wagered, total_earned, signup_claimed)
- `get_config() → Config` (admin, token_id, verifier_id, tier configs, timeout_ledgers, signup_bonus_amount)

### 10.3 Storage Layout

| Key Pattern                    | Storage Type | Description                                                                         |
| ------------------------------ | ------------ | ----------------------------------------------------------------------------------- |
| `Game:{id}`                    | Persistent   | player, tier, wager, max_guesses, rounds_played, settled, unresolved round metadata |
| `Round:{game_id, round_index}` | Persistent   | guess_hash (BytesN<32>), entropy (u64) — one entry per resolved round               |
| `Stats:{player}`               | Persistent   | games_played, wins, total_wagered, total_earned, signup_claimed                     |
| `Config`                       | Instance     | admin, token_id, verifier_id, tier configs, timeout_ledgers, signup_bonus_amount    |
| `NextGameId`                   | Instance     | Auto-incrementing game ID counter                                                   |

### 10.4 Configuration Parameters

| Parameter            | Default       | Description                                                          |
| -------------------- | ------------- | -------------------------------------------------------------------- |
| `timeout_ledgers`    | 720 (~1 hour) | Ledgers before an untouched or unresolved game can be timeout-closed |
| `unused_guess_bonus` | 10 (= 10%)    | Payout bonus per unused guess                                        |

Tier-specific:

| Tier ID      | Max Guesses | Fixed Wager | Base Multiplier |
| ------------ | ----------- | ----------- | --------------- |
| 0 (Novice)   | 10          | 10 PHANTOM  | 2×              |
| 1 (Standard) | 7           | 50 PHANTOM  | 5×              |
| 2 (Expert)   | 5           | 200 PHANTOM | 10×             |

---

## 11. Frontend Architecture

### 11.1 Stack

| Layer        | Technology                            | Purpose                                                        |
| ------------ | ------------------------------------- | -------------------------------------------------------------- |
| UI framework | React 19+                             | Component-based interface                                      |
| Server state | TanStack Query v5                     | Contract state fetching, caching, invalidation                 |
| Routing      | TanStack Router                       | File-based routes, type-safe params                            |
| Bundler      | Vite + oxc (voidzero)                 | Fast dev/build, optimized production                           |
| Hosting      | Cloudflare Pages                      | Edge-deployed, global CDN                                      |
| ZK proving   | `@noir-lang/noir_js` + `@aztec/bb.js` | In-browser Noir proof generation (WASM, inline on main thread) |
| Wallet       | `smart-account-kit`                   | Passkey-based Stellar smart wallets                            |
| Tx relay     | OZ Channels + Launchtube (fallback)   | Gasless transaction submission                                 |

### 11.2 Key Screens

**Lobby:**

- PHANTOM balance display.
- Tier selection cards (Novice / Standard / Expert) showing max guesses, fixed wager, and payout table.
- "Play" button → initiates `start_game` transaction.
- Contract activity indicator (active games).

**Game Board:**

- Grid with rows for each guess (max 5/7/10 depending on tier).
- 4-digit input per row (number pad or keyboard).
- Submit button → compute guess hash → `commit_guess` TX → waiting stage → resolver-owned `resolve_round` TX → sealed entropy → local feedback computation → animated reveal.
- Per-position colored indicators: 🟢 Seal, 🟡 Echo, ⬛ Miss.
- Locked (Sealed) positions shown with a lock icon — player sees their progress crystallizing.
- Status bar: "3/4 sealed", round counter, elapsed time.
- Proof generation happens inline on the main thread after game ends; progress indicator shown during proving.

**Results:**

- Win/Loss splash with animation.
- Payout breakdown: base payout + unused-guess bonus = final.
- Shareable game card (emoji grid):
  ```
  PhantomCode #4827 🔐 Expert (5 guesses)
  ⬛⬛⬛🟡  Round 1
  ⬛🟢⬛🟡  Round 2
  🟢🟢⬛🟡  Round 3
  🟢🟢🟢🟢  CRACKED in 4! 💰+197 PHANTOM
  ```
- Play again button.

**Profile / Leaderboard:**

- Lifetime stats: games played per tier, win rate, avg guesses, total PHANTOM earned/lost.
- Global leaderboard: best win rates, fewest average guesses, most PHANTOM earned.
- Future: daily challenge leaderboard.

### 11.3 Per-Round On-Chain Interaction

Each round is modeled as two on-chain steps with an intentional waiting stage:

1. Player enters guess digits locally.
2. Browser computes `guess_hash = Poseidon2(g0, g1, g2, g3)`.
3. Browser submits `commit_guess(game_id, guess_hash)` on-chain via relay.
4. UI shows commit submitted, then waits for the next ledger.
5. Resolver service submits `resolve_round(game_id)` on-chain.
6. Resolution confirms; browser reads the sealed entropy and derives code from entropy + constraints.
7. Browser computes feedback, updates UI, and reveals the row.

Operational UX target: roughly **10 seconds for commit**, then a short next-ledger wait, then **10 seconds for resolve**. After the final round, the browser generates a single ZK proof (inline on the main thread, not in a web worker) covering all resolved rounds, then submits `settle_game`. TanStack Query manages transaction state and retry logic throughout.

---

## 12. Cloudflare Backend

### 12.1 Workers

| Worker        | Route / Trigger              | Purpose                                                                     |
| ------------- | ---------------------------- | --------------------------------------------------------------------------- |
| `signup`      | `POST /api/signup`           | Verify new wallet, trigger `signup_bonus` via OZ Channels relay, rate-limit |
| `resolver`    | `POST /api/resolve-round`    | Submit resolver-owned `resolve_round` after the commit's ledger boundary    |
| `leaderboard` | `GET /api/leaderboard/:tier` | Cached leaderboard built from contract events                               |
| `daily-seed`  | Cron: `0 0 * * *`            | (Future) Generate and commit daily challenge seed                           |
| `analytics`   | `POST /api/event`            | Anonymized gameplay events (no PII)                                         |

### 12.2 Storage

- **KV:** Leaderboard cache, rate-limiting counters, daily seed commitments.
- **D1 (optional, future):** Game history index for replay viewer, built from contract events.

### 12.3 What Does NOT Go in the Backend

- **Game logic.** Zero game computation happens server-side.
- **Authoritative game state.** Per-round entropy is generated during `resolve_round` and stored on-chain. The backend may submit the resolver transaction, but it does not compute or persist authoritative outcomes off-chain.
- **Proof generation.** All Noir proving is client-side WASM.
- **Token transfers.** All PHANTOM movement is on-chain via Soroban.

The backend is operational infrastructure (signup flow, resolver submission, leaderboard caching), not authoritative game-state infrastructure.

---

## 13. Smart Account Kit Integration

### 13.1 What It Provides

Smart Account Kit (passkey-kit) enables:

- **Passkey-based wallet creation:** Player registers with Touch ID / Face ID / security key. No seed phrase, no browser extension.
- **Contract accounts (C... addresses):** The wallet is a Soroban smart contract supporting custom auth.
- **OZ Channels + Launchtube:** Gasless transaction relay — covers fees and sequence numbers. Player never needs XLM. OZ Channels is the primary relay; Launchtube serves as fallback.

Reference: [Smart Account Kit](https://github.com/kalepail/smart-account-kit), [Smart Wallets docs](https://developers.stellar.org/docs/build/guides/contract-accounts/smart-wallets), [Passkey prerequisites](https://developers.stellar.org/docs/build/apps/guestbook/passkeys-prerequisites).

### 13.2 PhantomCode Integration

- On first visit → create passkey smart wallet (one tap).
- Wallet's contract address = player identity on-chain.
- `start_game`, `commit_guess`, and `settle_game` are user-authorized transactions signed via passkey and submitted through relay infrastructure.
- `resolve_round` is resolver-owned and not a user-visible submission step, even though it is an on-chain transaction.
- Wallet holds PHANTOM balance via SAC trustline.
- No XLM required from the player at any point.

---

## 14. Security Model

### 14.1 Threat Matrix

| Threat                                                   | Mitigation                                                                                                                                                                                                                        |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Player pre-screens winnable games**                    | Entropy does not exist at commit time. It is generated only during the later `resolve_round`, after the guess hash is already recorded. The player cannot predict what code will emerge before committing.                        |
| **Observer reads contract state to reconstruct games**   | An observer can read resolved `RoundData` (guess hashes + entropies) and reconstruct past rounds' codes and feedback. However, they cannot predict future rounds' unresolved entropy, so this provides no strategic advantage.    |
| **Player claims false feedback**                         | Noir circuit derives the code from on-chain entropy and computes feedback deterministically. Invalid feedback → invalid proof → UltraHonk verifier rejects on-chain.                                                              |
| **Player changes guess after seeing entropy**            | The guess hash is committed on-chain before `resolve_round` generates entropy. The ZK circuit verifies that actual guess digits hash to the committed `guess_hash`. Changing the guess would require a Poseidon2 preimage attack. |
| **Player abandons unfavorable games (entropy shopping)** | Timeout refunds only apply to unplayed games. Once any guess has been submitted and entropy has been revealed, timeout resolution settles the game as a loss with no refund.                                                      |
| **High payout streaks**                                  | Payouts are minted on settlement; the main guardrails are fixed wager tiers and contract authorization.                                                                                                                           |
| **Sybil attacks for signup bonus**                       | One bonus per contract address (hard on-chain limit). Rate limiting in signup Worker (soft limit). Smart wallet creation costs Launchtube credits.                                                                                |
| **Validator manipulates PRNG**                           | Economic argument: manipulating per-round entropy for a game worth at most 200 PHANTOM is not worth validator node costs. Each round uses independent `env.prng().gen()`.                                                         |
| **Front-running settlement**                             | Settlement reads only the game's own stored `RoundData`. Proof is bound to specific on-chain guess hashes and entropies. No MEV opportunity.                                                                                      |
| **Replay attacks**                                       | Each proof is bound to a unique game's on-chain `RoundData` (guess hashes and entropies). The contract constructs public inputs from storage, so a proof from one game cannot verify against another game's data.                 |

### 14.2 Trust Assumptions (Explicit)

- **Soroban PRNG is not a hardened randomness beacon.** A colluding validator could theoretically influence per-round entropy, and current Soroban guidance also warns about blind-rerun misuse patterns around economically meaningful `env.prng()` calls. Separating `commit_guess` and `resolve_round` improves ordering and UX clarity but does not turn Soroban PRNG into a hardened randomness beacon. Stronger fairness guarantees would require a different randomness design.
- **The player's browser is honest to the player.** The browser computes feedback, derives codes, and generates proofs. A compromised browser could misrepresent the game to the player, but cannot cheat the contract (the ZK proof must still be valid).
- **Noir's constraint system is sound.** A bug in the circuit would allow false proofs. Mitigation: circuit audit in Phase 4.
- **UltraHonk verification is correct.** The on-chain verifier is a critical dependency. Mitigation: use the community-audited Soroban UltraHonk verifier.

---

## 15. Implementation Phases

### Phase 1: Core Game (MVP)

**Goal:** A playable game on testnet with all difficulty tiers.

- Noir circuit: flat multi-round circuit (up to 10 rounds) with per-round resolved entropy, guess hash verification, feedback computation, and constraint enforcement. Test with `nargo prove` / `nargo verify`.
- Soroban contracts: `phantom_game` (`__constructor`, `start_game`, `commit_guess`, `resolve_round`, `settle_game`, `signup_bonus`), PHANTOM SAC deployment.
- UltraHonk verifier deployment on testnet.
- Frontend: React app with game board, digit input, per-position feedback display, forward-only commit/wait/resolve/reveal stages per round. Proof generation via bb.js inline on main thread.
- Wallet: Smart Account Kit integration for signup + passkey signing + OZ Channels relay (Launchtube fallback).
- All three tiers (Novice/Standard/Expert) with configured fixed wagers and multipliers.
- Unused-guess bonus in settlement logic.
- Contract accounting cleanup and removal of reserve-model assumptions.
- No leaderboard. No daily challenge.

### Phase 2: Recursion + Optimization

**Goal:** Recursive proof chaining for reduced proving overhead.

- Upgrade Noir circuit to recursive proof chain (per-round incremental proofs → single final proof) to reduce peak memory and enable progressive proving during gameplay.
- Web worker proof generation (currently blocked by bb.js WASM threading limitations).
- Shareable game cards.

### Phase 3: Social + Growth

**Goal:** Retention and virality features.

- Global leaderboard (built from contract events, cached in Cloudflare KV).
- Player profile pages with lifetime stats.
- Daily challenge mode (shared seed, competitive leaderboard, fixed free entry).
- Cloudflare analytics pipeline.
- Mobile optimization (test proof generation on phones/tablets).

### Phase 4: Hardening + Mainnet

**Goal:** Production readiness.

- Security audit: Noir circuit (constraint enforcement correctness, no soundness bugs).
- Security audit: Soroban contracts (accounting arithmetic, overflow, access control).
- Load testing: UltraHonk verification costs on Soroban mainnet.
- House edge analysis: Monte Carlo simulation of win rates per tier at optimal play.
- Mainnet deployment.
- Monitoring and alerting for contract activity and token supply changes.

---

## 16. References and Links

### Stellar / Soroban

- Soroban Smart Contracts Platform: https://stellar.org/soroban
- Soroban Storage (persisting data): https://soroban.stellar.org/docs/soroban-internals/persisting-data
- `getLedgerEntries` RPC: https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
- PRNG Module: https://docs.rs/soroban-sdk/latest/soroban_sdk/prng/index.html
- Fees and Metering: https://developers.stellar.org/docs/learn/fundamentals/fees-resource-limits-metering
- Token Example Contract: https://developers.stellar.org/docs/build/smart-contracts/example-contracts/tokens
- Stellar Asset Contract (SAC): https://developers.stellar.org/docs/tokens/stellar-asset-contract
- Custom SAC Admin: https://developers.stellar.org/docs/build/guides/tokens/custom-sac-admin
- Smart Wallets: https://developers.stellar.org/docs/build/guides/contract-accounts/smart-wallets
- Liquidity Pool Example: https://developers.stellar.org/docs/build/smart-contracts/example-contracts/liquidity-pool

### Smart Account Kit / Wallets

- Smart Account Kit: https://github.com/kalepail/smart-account-kit
- Passkey Kit: https://github.com/kalepail/passkey-kit
- Passkey Prerequisites: https://developers.stellar.org/docs/build/apps/guestbook/passkeys-prerequisites
- Smart Wallet Demo App: https://github.com/stellar/smart-wallet-demo-app

### Noir / ZK

- Noir Documentation: https://noir-lang.org/docs/
- Noir Recursive Proofs: https://noir-lang.org/docs/noir/standard_library/recursion
- Noir Recursion How-To (NoirJS): https://noir-lang.org/docs/dev/how_to/how-to-recursion
- Noir Hash Functions (Poseidon): https://noir-lang.org/docs/noir/standard_library/cryptographic_primitives/hashes
- bb.js Browser Guide: https://barretenberg.aztec.network/docs/nightly/how_to_guides/on-the-browser/
- NoirJS Web App Tutorial: https://noir-lang.org/docs/tutorials/noirjs_app
- UltraHonk Verifier on Soroban: https://jamesbachini.com/noir-on-stellar/
- UltraHonk Soroban Milestone: https://hackmd.io/@indextree/rJPW3jU6lx
- Veridise ZK Mastermind Implementations: https://github.com/Veridise/zk-language-comparison
- BattleZips-Noir: https://github.com/BattleZips/BattleZips-Noir

### Game Design

- Provably Fair Randomness (Chainlink): https://chain.link/article/provably-fair-randomness
- Commit-Reveal Pattern: https://speedrunethereum.com/guides/commit-reveal-scheme
- Soroban PRNG Security: https://hackmd.io/@grant-stellar/BkBXiPIY0

### Frontend / Infra

- TanStack Query: https://tanstack.com/query
- TanStack Router: https://tanstack.com/router
- Vite: https://vite.dev
- Cloudflare Pages: https://pages.cloudflare.com
- Cloudflare Workers: https://workers.cloudflare.com
