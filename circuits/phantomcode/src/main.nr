// ============================================================
// PhantomCode ZK Circuit -- Per-Round On-Chain Entropy
// ============================================================
// Proves that an entire game history (up to 10 rounds) was
// played honestly with per-round on-chain entropy.
//
// Public inputs: guess_hashes, round_entropies, num_rounds,
//   won, tier_max_guesses
// Private inputs: guesses, seal_flags, echo_flags
//
// Anti-cheat: guess committed (hashed) before entropy exists.
// ZK proof is the sole proof of honest gameplay -- contract
// never computes game logic.
// ============================================================

// Maximum rounds supported (array dimension).
global MAX_ROUNDS: u32 = 10;
// Code length (4 digits per code).
global CODE_LEN: u32 = 4;
// Digit range 0-9.
global NUM_DIGITS: u32 = 10;

// ============================================================
// Poseidon2 sponge hash
// ============================================================
// Sponge construction using poseidon2_permutation builtin.
// Parameters: Rate=3, Capacity=1, State=4 Field elements
// IV = message_size * 2^64, placed at state[RATE]
global RATE: u32 = 3;
global TWO_POW_64: Field = 18446744073709551616;

fn poseidon2_hash<let N: u32>(inputs: [Field; N], message_size: u32) -> Field {
    let iv: Field = (message_size as Field) * TWO_POW_64;
    let mut state: [Field; 4] = [0; 4];
    state[RATE] = iv;

    let mut cache: [Field; 3] = [0; 3];
    let mut cache_size: u32 = 0;

    for i in 0..N {
        if (i as u32) < message_size {
            if cache_size == RATE {
                // Perform duplex: add cache to state, permute
                for j in 0..RATE {
                    state[j] += cache[j];
                }
                state = std::hash::poseidon2_permutation(state, 4);
                // Reset cache
                cache = [0; 3];
                cache[0] = inputs[i];
                cache_size = 1;
            } else {
                cache[cache_size] = inputs[i];
                cache_size += 1;
            }
        }
    }

    // Final duplex (squeeze): add remaining cache to state (zero-padded), permute
    for j in 0..RATE {
        state[j] += cache[j];
    }
    state = std::hash::poseidon2_permutation(state, 4);

    state[0]
}

// ============================================================
// Convert a Field element to a digit 0-9
// ============================================================
fn field_to_digit(f: Field) -> u8 {
    let bytes = f.to_be_bytes::<32>();
    let low_byte: u8 = bytes[31];
    low_byte % 10
}

// ============================================================
// Main circuit entry point
// ============================================================
fn main(
    // --- Public inputs (verified against contract storage) ---
    guess_hashes: pub [Field; 10],
    round_entropies: pub [Field; 10],
    num_rounds: pub u8,
    won: pub bool,
    tier_max_guesses: pub u8,
    // --- Private inputs (never on-chain) ---
    guesses: [[u8; 4]; 10],
    seal_flags: [[bool; 4]; 10],
    echo_flags: [[bool; 4]; 10],
) {
    // --------------------------------------------------------
    // 1. Bounds checks
    // --------------------------------------------------------
    assert(num_rounds as u32 <= tier_max_guesses as u32, "num_rounds exceeds tier_max_guesses");
    assert(num_rounds as u32 >= 1, "Must play at least one round");
    assert(
        (tier_max_guesses == 5) | (tier_max_guesses == 7) | (tier_max_guesses == 10),
        "Invalid tier_max_guesses",
    );

    // Validate all active guess digits are in range 0-9
    for r in 0..MAX_ROUNDS {
        let is_active: bool = (r as u8) < num_rounds;
        for p in 0..CODE_LEN {
            if is_active {
                assert((guesses[r][p] as u32) < NUM_DIGITS, "Guess digit out of range");
            }
        }
    }

    // --------------------------------------------------------
    // 2. Game replay
    // --------------------------------------------------------
    let mut locked_pos: [bool; 4] = [false; 4];
    let mut locked_digit: [u8; 4] = [0; 4];
    let mut confirmed: [bool; 10] = [false; 10];
    let mut ever_positive: [bool; 10] = [false; 10];
    let mut forbidden_pair: [[bool; 10]; 4] = [[false; 10]; 4];
    let mut digit_guessed: [bool; 10] = [false; 10];

    let mut any_round_all_seals = false;

    for r in 0..MAX_ROUNDS {
        let is_active: bool = (r as u8) < num_rounds;

        if is_active {
            // --------------------------------------------------
            // 2a. Verify guess hash matches committed hash
            // --------------------------------------------------
            let computed_hash = poseidon2_hash(
                [
                    guesses[r][0] as Field,
                    guesses[r][1] as Field,
                    guesses[r][2] as Field,
                    guesses[r][3] as Field,
                ],
                4,
            );
            assert(computed_hash == guess_hashes[r], "Guess hash mismatch");

            // --------------------------------------------------
            // 2b. Derive code from per-round entropy + constraints
            // --------------------------------------------------
            let code = generate_constrained_code(
                round_entropies[r],
                locked_pos,
                locked_digit,
                confirmed,
                ever_positive,
                forbidden_pair,
                digit_guessed,
            );

            // Validate code digits are in range 0-9
            for p in 0..CODE_LEN {
                assert((code[p] as u32) < NUM_DIGITS, "Code digit out of range");
            }

            // --------------------------------------------------
            // 2c. Compute feedback and verify against private inputs
            // --------------------------------------------------
            let (computed_seals, computed_echoes) = compute_feedback(code, guesses[r]);

            for p in 0..CODE_LEN {
                assert(computed_seals[p] == seal_flags[r][p], "Seal flag mismatch");
                assert(computed_echoes[p] == echo_flags[r][p], "Echo flag mismatch");
            }

            // --------------------------------------------------
            // 2d. Check for win (all 4 seals)
            // --------------------------------------------------
            let mut all_seals = true;
            for p in 0..CODE_LEN {
                if !computed_seals[p] {
                    all_seals = false;
                }
            }
            if all_seals {
                any_round_all_seals = true;
            }

            // --------------------------------------------------
            // 2e. Update constraint accumulators
            // --------------------------------------------------
            for p in 0..CODE_LEN {
                let guess_digit = guesses[r][p];
                digit_guessed[guess_digit as u32] = true;
                if computed_seals[p] {
                    locked_pos[p] = true;
                    locked_digit[p] = guess_digit;
                    confirmed[guess_digit as u32] = true;
                    ever_positive[guess_digit as u32] = true;
                } else if computed_echoes[p] {
                    confirmed[guess_digit as u32] = true;
                    ever_positive[guess_digit as u32] = true;
                    forbidden_pair[p][guess_digit as u32] = true;
                } else {
                    forbidden_pair[p][guess_digit as u32] = true;
                }
            }
        } else {
            // Inactive rounds must have zero hashes and zero entropies
            assert(guess_hashes[r] == 0, "Inactive round has non-zero guess hash");
            assert(round_entropies[r] == 0, "Inactive round has non-zero entropy");
            for p in 0..CODE_LEN {
                assert(seal_flags[r][p] == false, "Inactive round has non-zero seal");
                assert(echo_flags[r][p] == false, "Inactive round has non-zero echo");
            }
        }
    }

    // --------------------------------------------------------
    // 3. Outcome verification
    // --------------------------------------------------------
    assert(won == any_round_all_seals, "Won flag does not match game outcome");
}

// ============================================================
// Generate a constrained code from per-round entropy
// ============================================================
// Deterministic 3-phase construction (no resampling):
//   Phase 0: Copy locked digits (from prior Seals)
//   Phase 1: Place confirmed digits at valid unlocked positions
//   Phase 2: Fill remaining positions with allowed digits
fn generate_constrained_code(
    entropy: Field,
    locked_pos: [bool; 4],
    locked_digit: [u8; 4],
    confirmed: [bool; 10],
    ever_positive: [bool; 10],
    forbidden_pair: [[bool; 10]; 4],
    digit_guessed: [bool; 10],
) -> [u8; 4] {
    let mut code: [u8; 4] = [0; 4];
    let mut assigned: [bool; 4] = [false; 4];

    // Phase 0: Copy locked positions
    for p in 0..CODE_LEN {
        if locked_pos[p] {
            code[p] = locked_digit[p];
            assigned[p] = true;
        }
    }

    // Phase 1: Place confirmed digits at valid unlocked positions
    for d in 0..NUM_DIGITS {
        if confirmed[d] {
            // Check if already placed at a locked position
            let mut already_placed = false;
            for p in 0..CODE_LEN {
                if locked_pos[p] & (locked_digit[p] as u32 == d) {
                    already_placed = true;
                }
            }

            if !already_placed {
                // Count valid positions (unlocked, not forbidden for this digit)
                let mut valid_count: u32 = 0;
                let mut valid_positions: [u32; 4] = [0; 4];
                for p in 0..CODE_LEN {
                    if (!assigned[p]) & (!forbidden_pair[p][d]) {
                        valid_positions[valid_count] = p;
                        valid_count += 1;
                    }
                }

                if valid_count > 0 {
                    // Select position using entropy
                    let hash = poseidon2_hash([entropy, d as Field], 2);
                    let hash_bytes = hash.to_be_bytes::<32>();
                    let raw: u32 = hash_bytes[31] as u32;
                    let idx = raw % valid_count;

                    // Select position at the computed index
                    let mut selected_pos: u32 = valid_positions[0];
                    for i in 0..CODE_LEN {
                        if (i as u32) == idx {
                            selected_pos = valid_positions[i];
                        }
                    }

                    code[selected_pos] = d as u8;
                    assigned[selected_pos] = true;
                }
            }
        }
    }

    // Phase 2: Fill remaining positions with allowed digits
    for p in 0..CODE_LEN {
        if !assigned[p] {
            // Build allowed digits for this position
            let mut allowed: [u8; 10] = [0; 10];
            let mut allowed_count: u32 = 0;
            for d in 0..NUM_DIGITS {
                let globally_forbidden = digit_guessed[d] & (!ever_positive[d]);
                if (!globally_forbidden) & (!forbidden_pair[p][d]) {
                    allowed[allowed_count] = d as u8;
                    allowed_count += 1;
                }
            }

            if allowed_count > 0 {
                // Select digit using entropy (offset by 10 to avoid Phase 1 collision)
                let hash = poseidon2_hash([entropy, (p + 10) as Field], 2);
                let hash_bytes = hash.to_be_bytes::<32>();
                let raw: u32 = hash_bytes[31] as u32;
                let idx = raw % allowed_count;

                // Select digit at the computed index
                let mut selected_digit: u8 = allowed[0];
                for i in 0..NUM_DIGITS {
                    if (i as u32) == idx {
                        selected_digit = allowed[i];
                    }
                }

                code[p] = selected_digit;
            }
        }
    }

    code
}

// ============================================================
// Compute per-position Mastermind feedback
// ============================================================
// Two-pass algorithm:
//   Pass 1: Seals (exact position+digit match)
//   Pass 2: Echoes (digit present but wrong position)
fn compute_feedback(code: [u8; 4], guess: [u8; 4]) -> ([bool; 4], [bool; 4]) {
    let mut seals: [bool; 4] = [false; 4];
    let mut echoes: [bool; 4] = [false; 4];
    let mut code_claimed: [bool; 4] = [false; 4];
    let mut guess_claimed: [bool; 4] = [false; 4];

    // Pass 1: Seals (exact matches)
    for p in 0..CODE_LEN {
        if guess[p] == code[p] {
            seals[p] = true;
            code_claimed[p] = true;
            guess_claimed[p] = true;
        }
    }

    // Pass 2: Echoes (correct digit, wrong position)
    for gp in 0..CODE_LEN {
        if !guess_claimed[gp] {
            for cp in 0..CODE_LEN {
                if (!guess_claimed[gp]) & (!code_claimed[cp]) {
                    if guess[gp] == code[cp] {
                        echoes[gp] = true;
                        code_claimed[cp] = true;
                        guess_claimed[gp] = true;
                    }
                }
            }
        }
    }

    (seals, echoes)
}

// ============================================================
// Tests
// ============================================================

// --- Poseidon2 hash tests ---

#[test]
fn test_poseidon2_deterministic() {
    let h1 = poseidon2_hash([42, 99], 2);
    let h2 = poseidon2_hash([42, 99], 2);
    assert(h1 == h2);
}

#[test]
fn test_poseidon2_different_inputs() {
    let h1 = poseidon2_hash([42, 99], 2);
    let h2 = poseidon2_hash([99, 42], 2);
    assert(h1 != h2);
}

#[test]
fn test_poseidon2_single_element() {
    let h = poseidon2_hash([42], 1);
    assert(h != 0);
}

// --- Feedback computation tests ---

#[test]
fn test_feedback_all_seals() {
    let code: [u8; 4] = [1, 2, 3, 4];
    let guess: [u8; 4] = [1, 2, 3, 4];
    let (seals, echoes) = compute_feedback(code, guess);
    assert(seals == [true, true, true, true]);
    assert(echoes == [false, false, false, false]);
}

#[test]
fn test_feedback_no_match() {
    let code: [u8; 4] = [1, 2, 3, 4];
    let guess: [u8; 4] = [5, 6, 7, 8];
    let (seals, echoes) = compute_feedback(code, guess);
    assert(seals == [false, false, false, false]);
    assert(echoes == [false, false, false, false]);
}

#[test]
fn test_feedback_mixed() {
    let code: [u8; 4] = [1, 2, 3, 4];
    let guess: [u8; 4] = [1, 3, 2, 5];
    let (seals, echoes) = compute_feedback(code, guess);
    assert(seals == [true, false, false, false]);
    assert(echoes == [false, true, true, false]);
}

#[test]
fn test_feedback_all_echoes() {
    let code: [u8; 4] = [1, 2, 3, 4];
    let guess: [u8; 4] = [4, 3, 2, 1];
    let (seals, echoes) = compute_feedback(code, guess);
    assert(seals == [false, false, false, false]);
    assert(echoes == [true, true, true, true]);
}

#[test]
fn test_feedback_duplicate_handling() {
    let code: [u8; 4] = [1, 1, 2, 3];
    let guess: [u8; 4] = [1, 2, 1, 0];
    let (seals, echoes) = compute_feedback(code, guess);
    // Position 0: seal (1==1)
    // Position 1: echo (2 is at code[2])
    // Position 2: echo (1 is at code[1], unclaimed)
    // Position 3: miss (0 not in code)
    assert(seals == [true, false, false, false]);
    assert(echoes == [false, true, true, false]);
}

// --- Field to digit tests ---

#[test]
fn test_field_to_digit_range() {
    for i in 0..20 {
        let h = poseidon2_hash([i as Field], 1);
        let d = field_to_digit(h);
        assert((d as u32) < 10);
    }
}

// --- Code generation tests ---

#[test]
fn test_generate_code_no_constraints() {
    // With no constraints, should generate a valid 4-digit code
    let entropy: Field = 42;
    let code = generate_constrained_code(
        entropy,
        [false; 4],
        [0; 4],
        [false; 10],
        [false; 10],
        [[false; 10]; 4],
        [false; 10],
    );
    for p in 0..4 {
        assert((code[p] as u32) < 10);
    }
}

#[test]
fn test_generate_code_with_locked_positions() {
    // Lock positions 0 and 2
    let mut locked_pos: [bool; 4] = [false; 4];
    locked_pos[0] = true;
    locked_pos[2] = true;
    let mut locked_digit: [u8; 4] = [0; 4];
    locked_digit[0] = 5;
    locked_digit[2] = 7;

    let entropy: Field = 42;
    let code = generate_constrained_code(
        entropy,
        locked_pos,
        locked_digit,
        [false; 10],
        [false; 10],
        [[false; 10]; 4],
        [false; 10],
    );

    assert(code[0] == 5);
    assert(code[2] == 7);
    assert((code[1] as u32) < 10);
    assert((code[3] as u32) < 10);
}

#[test]
fn test_generate_code_deterministic() {
    let entropy: Field = 123;
    let code1 = generate_constrained_code(
        entropy,
        [false; 4],
        [0; 4],
        [false; 10],
        [false; 10],
        [[false; 10]; 4],
        [false; 10],
    );
    let code2 = generate_constrained_code(
        entropy,
        [false; 4],
        [0; 4],
        [false; 10],
        [false; 10],
        [[false; 10]; 4],
        [false; 10],
    );
    assert(code1 == code2);
}

#[test]
fn test_generate_code_different_entropy() {
    let code1 = generate_constrained_code(
        42,
        [false; 4],
        [0; 4],
        [false; 10],
        [false; 10],
        [[false; 10]; 4],
        [false; 10],
    );
    let code2 = generate_constrained_code(
        43,
        [false; 4],
        [0; 4],
        [false; 10],
        [false; 10],
        [[false; 10]; 4],
        [false; 10],
    );
    // Different entropy should (almost certainly) produce different codes
    let same = (code1[0] == code2[0]) & (code1[1] == code2[1])
        & (code1[2] == code2[2]) & (code1[3] == code2[3]);
    assert(!same);
}

// --- Full game replay test ---

#[test]
fn test_1_round_win() {
    // Set up a 1-round winning game
    let entropy: Field = 42;

    // Generate code from entropy with no constraints
    let code = generate_constrained_code(
        entropy,
        [false; 4],
        [0; 4],
        [false; 10],
        [false; 10],
        [[false; 10]; 4],
        [false; 10],
    );

    // The guess IS the code (guaranteed win)
    let guess: [u8; 4] = code;

    // Compute the guess hash
    let guess_hash = poseidon2_hash(
        [guess[0] as Field, guess[1] as Field, guess[2] as Field, guess[3] as Field],
        4,
    );

    // Build padded arrays
    let mut guess_hashes: [Field; 10] = [0; 10];
    guess_hashes[0] = guess_hash;

    let mut round_entropies: [Field; 10] = [0; 10];
    round_entropies[0] = entropy;

    let mut guesses: [[u8; 4]; 10] = [[0; 4]; 10];
    guesses[0] = guess;

    let mut seal_flags: [[bool; 4]; 10] = [[false; 4]; 10];
    seal_flags[0] = [true, true, true, true];

    let echo_flags: [[bool; 4]; 10] = [[false; 4]; 10];

    main(
        guess_hashes,
        round_entropies,
        1,    // num_rounds
        true, // won
        7,    // tier_max_guesses (Standard)
        guesses,
        seal_flags,
        echo_flags,
    );
}

#[test]
fn test_1_round_loss() {
    let entropy: Field = 42;

    // Generate code
    let code = generate_constrained_code(
        entropy,
        [false; 4],
        [0; 4],
        [false; 10],
        [false; 10],
        [[false; 10]; 4],
        [false; 10],
    );

    // Make a guess that's all different from the code
    let mut guess: [u8; 4] = [0; 4];
    for p in 0..4 {
        guess[p] = (code[p] + 5) % 10;
    }

    // Compute feedback
    let (seals, echoes) = compute_feedback(code, guess);

    let guess_hash = poseidon2_hash(
        [guess[0] as Field, guess[1] as Field, guess[2] as Field, guess[3] as Field],
        4,
    );

    let mut guess_hashes: [Field; 10] = [0; 10];
    guess_hashes[0] = guess_hash;

    let mut round_entropies: [Field; 10] = [0; 10];
    round_entropies[0] = entropy;

    let mut guesses: [[u8; 4]; 10] = [[0; 4]; 10];
    guesses[0] = guess;

    let mut seal_flags: [[bool; 4]; 10] = [[false; 4]; 10];
    seal_flags[0] = seals;

    let mut echo_flags: [[bool; 4]; 10] = [[false; 4]; 10];
    echo_flags[0] = echoes;

    // Check no seals (should be a loss for 1 round with max_guesses=1)
    // Use tier_max_guesses=5 (Expert), num_rounds=1, won=false
    main(
        guess_hashes,
        round_entropies,
        1,     // num_rounds
        false, // won (not all seals)
        5,     // tier_max_guesses
        guesses,
        seal_flags,
        echo_flags,
    );
}

// --- Multi-round game replay tests ---

#[test]
fn test_2_round_win_with_constraints() {
    // 2-round game: Round 0 gets mixed feedback, Round 1 cracks the code.
    // This exercises constraint accumulation (seals, echoes, misses) across rounds.

    let entropy0: Field = 100;
    let entropy1: Field = 200;

    // ---- Round 0: no constraints ----
    let code0 = generate_constrained_code(
        entropy0,
        [false; 4],
        [0; 4],
        [false; 10],
        [false; 10],
        [[false; 10]; 4],
        [false; 10],
    );

    // Guess: shift each digit by +3 mod 10, so we get a mix of feedback
    // (some positions might coincidentally match, giving varied feedback)
    let mut guess0: [u8; 4] = [0; 4];
    for p in 0..4 {
        guess0[p] = (code0[p] + 3) % 10;
    }

    let (seals0, echoes0) = compute_feedback(code0, guess0);
    let guess_hash0 = poseidon2_hash(
        [guess0[0] as Field, guess0[1] as Field, guess0[2] as Field, guess0[3] as Field],
        4,
    );

    // ---- Accumulate constraints from Round 0 (same logic as main()) ----
    let mut locked_pos: [bool; 4] = [false; 4];
    let mut locked_digit: [u8; 4] = [0; 4];
    let mut confirmed: [bool; 10] = [false; 10];
    let mut ever_positive: [bool; 10] = [false; 10];
    let mut forbidden_pair: [[bool; 10]; 4] = [[false; 10]; 4];
    let mut digit_guessed: [bool; 10] = [false; 10];

    for p in 0..CODE_LEN {
        let guess_digit = guess0[p];
        digit_guessed[guess_digit as u32] = true;
        if seals0[p] {
            locked_pos[p] = true;
            locked_digit[p] = guess_digit;
            confirmed[guess_digit as u32] = true;
            ever_positive[guess_digit as u32] = true;
        } else if echoes0[p] {
            confirmed[guess_digit as u32] = true;
            ever_positive[guess_digit as u32] = true;
            forbidden_pair[p][guess_digit as u32] = true;
        } else {
            forbidden_pair[p][guess_digit as u32] = true;
        }
    }

    // ---- Round 1: derive code WITH accumulated constraints ----
    let code1 = generate_constrained_code(
        entropy1,
        locked_pos,
        locked_digit,
        confirmed,
        ever_positive,
        forbidden_pair,
        digit_guessed,
    );

    // Guess the exact code for a win
    let guess1: [u8; 4] = code1;
    let (seals1, echoes1) = compute_feedback(code1, guess1);

    // Verify it's actually a win
    for p in 0..4 {
        assert(seals1[p], "Expected all seals in round 1");
    }

    let guess_hash1 = poseidon2_hash(
        [guess1[0] as Field, guess1[1] as Field, guess1[2] as Field, guess1[3] as Field],
        4,
    );

    // ---- Build padded arrays for main() ----
    let mut guess_hashes: [Field; 10] = [0; 10];
    guess_hashes[0] = guess_hash0;
    guess_hashes[1] = guess_hash1;

    let mut round_entropies: [Field; 10] = [0; 10];
    round_entropies[0] = entropy0;
    round_entropies[1] = entropy1;

    let mut guesses: [[u8; 4]; 10] = [[0; 4]; 10];
    guesses[0] = guess0;
    guesses[1] = guess1;

    let mut seal_flags: [[bool; 4]; 10] = [[false; 4]; 10];
    seal_flags[0] = seals0;
    seal_flags[1] = seals1;

    let mut echo_flags: [[bool; 4]; 10] = [[false; 4]; 10];
    echo_flags[0] = echoes0;
    echo_flags[1] = echoes1;

    main(
        guess_hashes,
        round_entropies,
        2,    // num_rounds
        true, // won (round 1 is all seals)
        7,    // tier_max_guesses (Standard)
        guesses,
        seal_flags,
        echo_flags,
    );
}

#[test]
fn test_3_round_loss_with_constraint_accumulation() {
    // 3-round game where the player never cracks the code.
    // Exercises constraint accumulation over 3 rounds with varied feedback.

    let entropy0: Field = 500;
    let entropy1: Field = 600;
    let entropy2: Field = 700;

    // ---- Round 0: no constraints ----
    let mut locked_pos: [bool; 4] = [false; 4];
    let mut locked_digit: [u8; 4] = [0; 4];
    let mut confirmed: [bool; 10] = [false; 10];
    let mut ever_positive: [bool; 10] = [false; 10];
    let mut forbidden_pair: [[bool; 10]; 4] = [[false; 10]; 4];
    let mut digit_guessed: [bool; 10] = [false; 10];

    let code0 = generate_constrained_code(
        entropy0,
        locked_pos,
        locked_digit,
        confirmed,
        ever_positive,
        forbidden_pair,
        digit_guessed,
    );

    // Guess: shift digits by +2
    let mut guess0: [u8; 4] = [0; 4];
    for p in 0..4 {
        guess0[p] = (code0[p] + 2) % 10;
    }

    let (seals0, echoes0) = compute_feedback(code0, guess0);
    let guess_hash0 = poseidon2_hash(
        [guess0[0] as Field, guess0[1] as Field, guess0[2] as Field, guess0[3] as Field],
        4,
    );

    // Accumulate constraints from Round 0
    for p in 0..CODE_LEN {
        let gd = guess0[p];
        digit_guessed[gd as u32] = true;
        if seals0[p] {
            locked_pos[p] = true;
            locked_digit[p] = gd;
            confirmed[gd as u32] = true;
            ever_positive[gd as u32] = true;
        } else if echoes0[p] {
            confirmed[gd as u32] = true;
            ever_positive[gd as u32] = true;
            forbidden_pair[p][gd as u32] = true;
        } else {
            forbidden_pair[p][gd as u32] = true;
        }
    }

    // ---- Round 1: with constraints from Round 0 ----
    let code1 = generate_constrained_code(
        entropy1,
        locked_pos,
        locked_digit,
        confirmed,
        ever_positive,
        forbidden_pair,
        digit_guessed,
    );

    // Guess: shift code by +4
    let mut guess1: [u8; 4] = [0; 4];
    for p in 0..4 {
        guess1[p] = (code1[p] + 4) % 10;
    }

    let (seals1, echoes1) = compute_feedback(code1, guess1);
    let guess_hash1 = poseidon2_hash(
        [guess1[0] as Field, guess1[1] as Field, guess1[2] as Field, guess1[3] as Field],
        4,
    );

    // Accumulate constraints from Round 1
    for p in 0..CODE_LEN {
        let gd = guess1[p];
        digit_guessed[gd as u32] = true;
        if seals1[p] {
            locked_pos[p] = true;
            locked_digit[p] = gd;
            confirmed[gd as u32] = true;
            ever_positive[gd as u32] = true;
        } else if echoes1[p] {
            confirmed[gd as u32] = true;
            ever_positive[gd as u32] = true;
            forbidden_pair[p][gd as u32] = true;
        } else {
            forbidden_pair[p][gd as u32] = true;
        }
    }

    // ---- Round 2: with constraints from Rounds 0+1 ----
    let code2 = generate_constrained_code(
        entropy2,
        locked_pos,
        locked_digit,
        confirmed,
        ever_positive,
        forbidden_pair,
        digit_guessed,
    );

    // Guess: shift code by +6
    let mut guess2: [u8; 4] = [0; 4];
    for p in 0..4 {
        guess2[p] = (code2[p] + 6) % 10;
    }

    let (seals2, echoes2) = compute_feedback(code2, guess2);
    let guess_hash2 = poseidon2_hash(
        [guess2[0] as Field, guess2[1] as Field, guess2[2] as Field, guess2[3] as Field],
        4,
    );

    // Verify not a win (at least one non-seal in round 2)
    let mut all_seals_r2 = true;
    for p in 0..4 {
        if !seals2[p] {
            all_seals_r2 = false;
        }
    }

    // Check none of the rounds were all-seals
    let mut any_win = false;

    let mut all0 = true;
    for p in 0..4 {
        if !seals0[p] { all0 = false; }
    }
    if all0 { any_win = true; }

    let mut all1 = true;
    for p in 0..4 {
        if !seals1[p] { all1 = false; }
    }
    if all1 { any_win = true; }

    if all_seals_r2 { any_win = true; }

    // Build padded arrays for main()
    let mut guess_hashes: [Field; 10] = [0; 10];
    guess_hashes[0] = guess_hash0;
    guess_hashes[1] = guess_hash1;
    guess_hashes[2] = guess_hash2;

    let mut round_entropies: [Field; 10] = [0; 10];
    round_entropies[0] = entropy0;
    round_entropies[1] = entropy1;
    round_entropies[2] = entropy2;

    let mut guesses_arr: [[u8; 4]; 10] = [[0; 4]; 10];
    guesses_arr[0] = guess0;
    guesses_arr[1] = guess1;
    guesses_arr[2] = guess2;

    let mut seal_flags: [[bool; 4]; 10] = [[false; 4]; 10];
    seal_flags[0] = seals0;
    seal_flags[1] = seals1;
    seal_flags[2] = seals2;

    let mut echo_flags: [[bool; 4]; 10] = [[false; 4]; 10];
    echo_flags[0] = echoes0;
    echo_flags[1] = echoes1;
    echo_flags[2] = echoes2;

    main(
        guess_hashes,
        round_entropies,
        3,        // num_rounds
        any_win,  // won flag matches whether any round was all-seals
        5,        // tier_max_guesses (Expert)
        guesses_arr,
        seal_flags,
        echo_flags,
    );
}

#[test]
fn test_3_round_win_on_round3() {
    // 3-round game: two misses then crack on round 3.
    // Exercises deep constraint accumulation before the winning round.

    let entropy0: Field = 1000;
    let entropy1: Field = 2000;
    let entropy2: Field = 3000;

    let mut locked_pos: [bool; 4] = [false; 4];
    let mut locked_digit: [u8; 4] = [0; 4];
    let mut confirmed: [bool; 10] = [false; 10];
    let mut ever_positive: [bool; 10] = [false; 10];
    let mut forbidden_pair: [[bool; 10]; 4] = [[false; 10]; 4];
    let mut digit_guessed: [bool; 10] = [false; 10];

    // ---- Round 0 ----
    let code0 = generate_constrained_code(
        entropy0, locked_pos, locked_digit, confirmed,
        ever_positive, forbidden_pair, digit_guessed,
    );

    // Guess: shift by +1
    let mut guess0: [u8; 4] = [0; 4];
    for p in 0..4 {
        guess0[p] = (code0[p] + 1) % 10;
    }
    let (seals0, echoes0) = compute_feedback(code0, guess0);
    let guess_hash0 = poseidon2_hash(
        [guess0[0] as Field, guess0[1] as Field, guess0[2] as Field, guess0[3] as Field],
        4,
    );

    // Accumulate constraints
    for p in 0..CODE_LEN {
        let gd = guess0[p];
        digit_guessed[gd as u32] = true;
        if seals0[p] {
            locked_pos[p] = true;
            locked_digit[p] = gd;
            confirmed[gd as u32] = true;
            ever_positive[gd as u32] = true;
        } else if echoes0[p] {
            confirmed[gd as u32] = true;
            ever_positive[gd as u32] = true;
            forbidden_pair[p][gd as u32] = true;
        } else {
            forbidden_pair[p][gd as u32] = true;
        }
    }

    // ---- Round 1 ----
    let code1 = generate_constrained_code(
        entropy1, locked_pos, locked_digit, confirmed,
        ever_positive, forbidden_pair, digit_guessed,
    );

    // Guess: shift by +5 (maximally different)
    let mut guess1: [u8; 4] = [0; 4];
    for p in 0..4 {
        guess1[p] = (code1[p] + 5) % 10;
    }
    let (seals1, echoes1) = compute_feedback(code1, guess1);
    let guess_hash1 = poseidon2_hash(
        [guess1[0] as Field, guess1[1] as Field, guess1[2] as Field, guess1[3] as Field],
        4,
    );

    // Accumulate constraints
    for p in 0..CODE_LEN {
        let gd = guess1[p];
        digit_guessed[gd as u32] = true;
        if seals1[p] {
            locked_pos[p] = true;
            locked_digit[p] = gd;
            confirmed[gd as u32] = true;
            ever_positive[gd as u32] = true;
        } else if echoes1[p] {
            confirmed[gd as u32] = true;
            ever_positive[gd as u32] = true;
            forbidden_pair[p][gd as u32] = true;
        } else {
            forbidden_pair[p][gd as u32] = true;
        }
    }

    // ---- Round 2: guess the exact code (win) ----
    let code2 = generate_constrained_code(
        entropy2, locked_pos, locked_digit, confirmed,
        ever_positive, forbidden_pair, digit_guessed,
    );

    let guess2: [u8; 4] = code2;
    let (seals2, echoes2) = compute_feedback(code2, guess2);
    let guess_hash2 = poseidon2_hash(
        [guess2[0] as Field, guess2[1] as Field, guess2[2] as Field, guess2[3] as Field],
        4,
    );

    // Build padded arrays
    let mut guess_hashes: [Field; 10] = [0; 10];
    guess_hashes[0] = guess_hash0;
    guess_hashes[1] = guess_hash1;
    guess_hashes[2] = guess_hash2;

    let mut round_entropies: [Field; 10] = [0; 10];
    round_entropies[0] = entropy0;
    round_entropies[1] = entropy1;
    round_entropies[2] = entropy2;

    let mut guesses_arr: [[u8; 4]; 10] = [[0; 4]; 10];
    guesses_arr[0] = guess0;
    guesses_arr[1] = guess1;
    guesses_arr[2] = guess2;

    let mut seal_flags: [[bool; 4]; 10] = [[false; 4]; 10];
    seal_flags[0] = seals0;
    seal_flags[1] = seals1;
    seal_flags[2] = seals2;

    let mut echo_flags: [[bool; 4]; 10] = [[false; 4]; 10];
    echo_flags[0] = echoes0;
    echo_flags[1] = echoes1;
    echo_flags[2] = echoes2;

    main(
        guess_hashes,
        round_entropies,
        3,    // num_rounds
        true, // won (round 2 guessed exact code)
        10,   // tier_max_guesses (Novice)
        guesses_arr,
        seal_flags,
        echo_flags,
    );
}

// --- Poseidon2 known-value test (for cross-language parity) ---

#[test]
fn test_poseidon2_known_value() {
    // Compute poseidon2_hash([42, 99], 2) and assert a known value.
    // This pins the Noir-side hash so the TS parity script can compare.
    let h = poseidon2_hash([42, 99], 2);
    let expected: Field = 0x08880ed96adc902ecd83221346d476db5ceaf3ce9af51bc291396b3ee80a0f09;
    assert(h == expected, "Poseidon2 known value mismatch -- TS/Noir parity broken");
}

// --- Codegen known-value test (for cross-language parity) ---

#[test]
fn test_codegen_known_value() {
    // Derive code from entropy=42 with no constraints.
    // This pins the Noir-side code digits for the TS parity script.
    let code = generate_constrained_code(
        42,
        [false; 4],
        [0; 4],
        [false; 10],
        [false; 10],
        [[false; 10]; 4],
        [false; 10],
    );
    assert(code[0] == 2, "Codegen parity: digit 0 mismatch");
    assert(code[1] == 9, "Codegen parity: digit 1 mismatch");
    assert(code[2] == 5, "Codegen parity: digit 2 mismatch");
    assert(code[3] == 3, "Codegen parity: digit 3 mismatch");
}
