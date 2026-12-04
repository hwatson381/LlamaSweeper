# DOMS performance review

A review of everything in [`wasm/src/doms`](../wasm/src/doms). It looks for performance improvements, and especially for "AI slop": code that is generic or overly cautious where minesweeper geometry would allow something simpler or faster.

## TL;DR

- **Most of the defensive code is dead, but it is also cold.** The caps, fallbacks and general-case paths that guard against situations minesweeper can't produce were never hit on any test board. Deleting them makes the code smaller but won't make DOMS faster.
- **The real slop is in the hot path.** Every DP state and every connectivity signature uses bitsets sized for the *whole board* (5–8 words for factors, 4–6 words per chain). Because a minesweeper frontier is local, only about 40 factors and about 20 reachable candidates are ever live at once. Both bitsets would fit in **one `u64`**. Hashing, interning, equality checks, sorting, popcounts and subset tests all scale with word count, and together they make up most of the runtime.
- **The per-signature transition cache gives less than it seems.** There are only about 2 states per signature, so "computed once per signature" works out to nearly once per state. Transitions take about 20% of total solve time.
- **The static pass's speed tuning targets a phase that takes about 2 ms.** The rules themselves are very valuable because they remove 19–51% of candidates. The node limits, pre-passes and no-allocation fast paths are not, because none of their limits are ever reached.
- **Some things look over-engineered but pay for themselves:** smart ordering, the sibling rules, pass 3 and absorption. Don't remove them (see [below](#things-that-look-like-slop-but-pay-for-themselves)).

## How this was measured

- Baseline: `cargo run --release --example doms_bench` with `DOMS_BENCH_SETS=evil,community:40,expert:40`, native Windows build, unmodified code.
- Counters: a throwaway copy of the crate with atomic counters and timers added to the suspected paths. This was not committed. The timers add overhead, so treat timings from that build as ratios only. The counts are exact.
- All runs gave the expected click counts (0 mismatches).

### Baseline profile (unmodified build, seconds)

| Set | Solve | Setup (static + order) | Expansion | of which transitions | Prune (all stages) |
| --- | ---: | ---: | ---: | ---: | ---: |
| evil199 | 3.21 | 0.23 (7%) | 1.20 (37%) | 0.65 (20%) | 1.47 (46%) |
| community ×40 | 9.95 | 0.45 (5%) | 3.82 (38%) | 1.98 (20%) | 5.07 (51%) |
| random expert ×40 | 0.96 | 0.16 (17%) | 0.32 (33%) | 0.17 (18%) | 0.39 (41%) |

The prune column breaks down as summaries, sort, pass 1, setup, pass 2 and pass 3, with each stage taking roughly 15–20% of pruning time on evil199.

### Measured facts (instrumented copy)

| Quantity | evil199 | community ×40 | expert ×40 |
| --- | ---: | ---: | ---: |
| Total factors (mines + 3BV units) | 479 | ≤420 | ≤306 |
| `factor_words` used for every state | 8 | ≤7 | ≤5 |
| Max factors live at once (slots needed) | **40** | **37** | **35** |
| `candidate_words` used per chain | 6 | ≤5 | ≤4 |
| Max undecided candidates reachable at any cut (slots needed) | **20** | **21** | **19** |
| Max candidate-index span of a single reveal | 57 | 115 | 90 |
| Max unfinished chains in a signature | 8 | 8 | 7 |
| States ÷ signatures processed | 2.2 | 2.1 | 1.8 |
| States whose chorded child was skipped (forced skip + exchange) | 23% | 21% | 27% |
| Static pass time | 2 ms | 1.5 ms/board | 1.75 ms/board |
| Candidates removed statically | 19% | 24% | 51% |

---

## 1. Hot-path issues: board-global bitsets where the frontier is local

### 1.1 Factor bitsets are board-wide, but only about 40 factors are ever live

[`FactorLayout::new`](../wasm/src/doms/frontier.rs#L120) numbers every mine and 3BV unit on the board, giving `factor_words = ceil(479 / 64) = 8` on evil199. Every state then stores, hashes, compares and copies all 8 words, even though `next_hits = hits & active` guarantees that only bits from the active window can be set. Due to 8-way adjacency, a factor is only live between its first and last solver in sweep order, which is a short interval. At most 40 are live at once.

**Fix: interval-colour factors into slots.** A factor's lifetime is the closed interval `[first solver, last solver]` in sweep order. Sort the intervals by start and give each one the lowest slot that is free, meaning a slot whose previous owner's `last < first`. For interval graphs this greedy method is optimal, so the slot count equals the maximum overlap (35–40 measured). A factor's slot never changes during its lifetime, so states never need remapping between layers.

- Fold single-solver factors (`first == last`) into a per-candidate constant: chording `c` always adds `#own mines − #own units` for them. They never enter a state, which keeps the slot count down. `SiblingRules::last_mines` must still count them as private mines.
- A slot can hold a mine at one time and a unit later, so `mine_factor_mask` and `bbbv_factor_mask` become per-layer masks. Pruning only compares states from the same layer, so it just takes that layer's mask.
- Keep `factor_words` generic (`ceil(slots / 64)`) so pathological boards still work. All current code already loops over `factor_words`.
- What gets faster: `StateTable` hash, match, store and copy; the expansion delta loop; `verdict`'s popcount loops; `Partner::need_hits` (currently a heap-allocated `Vec<u64>` per partner, which becomes an inline `u64`); prune summaries; `dominance_penalty_at_most`; and the analysis hook.

### 1.2 Chain reach bitsets are board-wide, but at most 21 candidates are reachable

A connectivity signature stores each unfinished chain's reach as a `candidate_words`-wide bitset (6 words on evil199). Every reach bit belongs to an undecided candidate that some decided chord reveals. Because reveals are local (8 neighbours plus kept borders of at most 4 openings), there are at most about 20 such candidates at any cut.

A simple sliding offset window does **not** fit, because reveal spans reach 115 indexes through openings. The same slot-colouring trick does work, though. Candidate `y` is live in reach from its first earlier revealer `r_y` until layer `y`. Colour the intervals `[r_y, y]`. That needs at most 21 slots, so **each chain becomes a single word**.

- This is valid because `chain_transition` clears `y` from every chain at layer `y`, before any later candidate can reuse its slot.
- What gets faster: `chain_transition` (OR, clear, canonical sort, intern hash and equality); the absorption scan; `signature_facts`; pass 2 and 3 `is_subset` and `refines_exactly`; and the prune bucket key, which no longer needs a heap allocation (see 1.4).
- The `chords` bitset that is used to reconstruct the solution stays candidate-indexed. Partner, node and absorption targets need a `slot_of[candidate]` lookup that is computed once per solve.
- The analysis hook and [`doms_analysis.rs`](../wasm/examples/doms_analysis.rs) would need the slot map to decode signatures.

This is a larger change than 1.1 because it touches `frontier.rs`, `prune.rs` and the analysis view. Do 1.1 first.

### 1.3 The per-signature transition cache mostly isn't one

[`solve_frontier`](../wasm/src/doms/frontier.rs#L761) computes `[compute(false), compute(true)]` once per (layer, signature) and assumes that many states share each signature. In practice there are only 1.8–2.2 states per signature, so this is close to per-state work. It accounts for about half of expansion time. Making each transition cheap (1.2) is the main fix, plus one small change:

- **Compute the chorded transition lazily.** `verdict` only needs `chains_reaching`, `partner_ok` and `alpha`, none of which depend on the transitions. 21–27% of states skip their chorded child, and with about 2 states per signature, many signatures never need `transition[1]` at all. This is a small, safe change.
- This also answers the idea in `doms-rambling.txt` about caching skip verdicts per signature. With only about 2 states per signature, such a cache would have little to reuse. `verdict` itself measured at roughly 3–5% of solve time, so it isn't worth caching.

### 1.4 Prune summaries allocate a `Vec` per signature per layer

[`bucket_by_reach: FxHashMap<Vec<u64>, usize>`](../wasm/src/doms/prune.rs#L289) builds a new `Vec` holding each signature's total reach just to use it as a key. On evil199 that is about 1M short-lived heap allocations, which partly explains why "summaries" takes 9% of solve time. With 1.2 the key becomes a `u64`. Without 1.2, hash the slice directly or sort the ids by reach.

---

## 2. Dead or overly cautious code (cases minesweeper can't produce)

None of these cost measurable time. They are listed for simplicity and readability, not speed.

| Item | Why minesweeper rules it out | Observed | Suggestion |
| --- | --- | --- | --- |
| [`coarsens_general`](../wasm/src/doms/prune.rs#L117), [`kuhn_augment`](../wasm/src/doms/prune.rs#L57) and the tests [`mask_and_general_matching_agree`](../wasm/src/doms/prune.rs#L617) and [`general_matching_handles_more_than_64_chains`](../wasm/src/doms/prune.rs#L725) (>64 fine chains) | Unfinished chains must be pairwise non-revealing pieces touching the frontier. 65 of them needs a frontier of about 130+ cells, and the state count would explode long before that. | max 8 chains, 0 calls | Replace with `if fine_count > 64 { return false; }`. Dominance pruning is optional, so failing to prove it is always safe. Delete both tests. |
| [`MAX_CANCEL_FACTORS = 32`](../wasm/src/doms/frontier.rs#L30) and [`truncate`](../wasm/src/doms/frontier.rs#L329) | A chord needs at most 8 flags and solves at most 9 island cells plus a few openings. A `u32` mask can't overflow. | max 5 mines / 8 units, 0 truncations | Remove the constant and the truncation. (`reduce.rs` already relies on this bound with `assert!(mines.len() <= 8 && units.len() <= 16)`, which is the right approach.) |
| [`MAX_PARTNERS = 64`](../wasm/src/doms/frontier.rs#L28) | A partner must reveal *every* later cell that `c` reveals, so it must be next to `c` or share an opening with it. | never hit | Harmless as a `u64` width guard. Leave it. |
| [`MAX_EXACT_REVEALS = 24`](../wasm/src/doms/frontier.rs#L29) fallback | Later reveals come from at most 8 neighbours plus kept borders of nearby openings. | max 14, never hit | Harmless. If it ever fires, its bound (`later_nodes.len()`) is very loose. A clique-cover bound (one per opening plus adjacent non-border candidates) would be much tighter, because all borders of one opening reveal each other. |
| [`WITNESS_NODE_LIMIT`](../wasm/src/doms/reduce.rs#L294), [`SWAP_NODE_LIMIT`](../wasm/src/doms/reduce.rs#L479), [`SWAP_PREPASS_NODE_LIMIT`](../wasm/src/doms/reduce.rs#L482) | The neighbour and witness lists they bound are tiny (≤21 neighbours measured). | 0 hits on all 81 boards | Keep them as safety nets, but there's nothing to tune. |

## 3. Speed tuning in the static pass

The static pass takes **2 ms on evil199** and about **1.5–1.75 ms per community or expert board**. That is 0.06% of evil199's solve time, and it only stands out on random expert boards (about 7%) because those solve in about 24 ms in total.

Several layers of `reduce.rs` exist only to make that phase faster:

- the witness-free `SwapCheck` pre-pass with its own node limit
- [`free_witnesses_break_case`](../wasm/src/doms/reduce.rs#L740), the "no allocation" root test
- the count pre-checks in `find_swap_partner`
- [`Spread`](../wasm/src/doms/reduce.rs#L486), which fills and clears per-candidate lookup tables
- the targeted re-queueing in `reduce_with_work_list`

The rules themselves are very effective: they remove 19% of candidates on evil199 and 51% on random expert boards. Those removals are what make the DP smaller. The speed tuning around them has no visible effect.

**Recommendation:** don't spend any more effort on static-pass speed. If any of these get in the way of adding or changing a rule, it's reasonable to simplify them. Check `static_pass_seconds` afterwards to confirm it stays in the millisecond range.

## 4. Things that look like slop but pay for themselves

Measured like-for-like with `DOMS_BENCH_ORDERS=auto,columns,columns-smart`:

- **Smart in-line ordering** ([`smart_strip_order`](../wasm/src/doms/order.rs#L206)): the 2^L subset DP looks excessive, but it cuts states by about 20% (expert: 964k → 759k, evil199: 1.91M → 1.64M) and is faster overall despite its setup cost (expert 1.46s vs 1.76s; evil199 3.81s vs 4.50s, from the instrumented build). Keep it.
- **Sibling rules** (forced skip, cancellation, exchange): these avoid building the chorded child for 21–27% of states. About a quarter of forced skips only succeed because of the cancellation check.
- **Pass 3 (finer dominates coarser):** removes 156k states on evil199 (9.5% of all states) and 595k across the community set.
- **Opening absorption:** absorbs 60k chains on evil199.

## 5. Smaller items

- **Order DP memory on wasm.** [`best`](../wasm/src/doms/order.rs#L303) is `Vec<WidthEstimate>` (24 bytes) × 2^L, allocated again for every line. That is up to about 25 MB per line at L = 20. On top of that, `crossing_counts` allocates three 2^L arrays twice per line. Wasm linear memory never shrinks, so this one-off spike raises the page's memory high-water mark. Reuse the buffers across lines and store only the fields the DP compares.
- **Native-only timers in the hot path.** `transition_lap` calls `Instant::now()` on every signature cache miss, which is about 1.5M calls on evil199. It compiles to a no-op on wasm, so the site isn't affected, but it slightly inflates native bench numbers.
- **The `chords` bitset copy.** Every insert and improvement copies `candidate_words` words. After 1.1 and 1.2 this becomes the largest part of each state. Storing per-layer back-pointers (parent index plus one bit) would remove the copy. However, keeping every layer can need far more memory than the current approach: near `max_states`, that is up to `max_states × layers × 5` bytes unless unreachable ancestors are discarded. Only pursue this if profiling after 1.1 and 1.2 shows it matters.
- **`hash_words`** runs a full SplitMix round per word. After 1.1 and 1.2 the table key is `(u32, u64)`, so this is a single mix and needs no further work.
- **`bits_of`** tests every bit position instead of iterating set bits, and `ChordModel::reordered` clones `adjacent_cells` twice. Both only run during setup and are negligible.

## Suggested order of work

1. **Factor slots (1.1):** self-contained within `FactorLayout` and the code that uses it, and touches every state.
2. **Lazy chorded transition (1.3):** a few lines of code.
3. **Delete dead generality (section 2):** `coarsens_general` and the cancel truncation.
4. **Reach slots (1.2):** the bigger change, which also fixes 1.4.
5. **Order DP buffer reuse (section 5).**

To validate each step, `doms_bench` must report 0 mismatches on `evil,community:40,expert:40`, and `cargo test --release --test doms_tests` must pass. To reproduce the counters, add atomic counters at the sites listed above. Each counter is a single `fetch_add` or `fetch_max`.
