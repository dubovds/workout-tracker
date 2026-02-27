# Code audit — discussion and decisions

Summary of audit findings, suggested actions, and trade-offs.

---

## CRITICAL: Open DB access (anon key + allow all)

**Finding:** Any client with `NEXT_PUBLIC_SUPABASE_ANON_KEY` can read/write all data. For a public deploy this is a real risk (data corruption/deletion).

**Assessment:** Correct. For a single-user personal app it’s an accepted risk; for anything public it’s not.

**Options:**

| Option | Effort | Notes |
|--------|--------|--------|
| **A. Leave as-is** | 0 | Document in README/TROUBLESHOOTING: “single-user, anon key is public, do not share.” OK for personal/local only. |
| **B. Supabase Auth** | High | Add sign-in (e.g. magic link or email). RLS: `auth.uid() = user_id` (add `user_id` to tables). Anon key stays public but rows are scoped per user. |
| **C. Service role only on server** | Medium | Move all writes/reads to API routes or server actions; use service role key only on server (never in client). Client never talks to Supabase directly. RLS can stay or be tightened. |

**Recommendation:**  
- Personal/single-user only → **A** + clear docs.  
- Plan to open to others or deploy publicly → **B** (or C if you want no direct client–Supabase).

---

## HIGH: No transaction when saving workout

**Finding:** Save is three steps (workouts → exercises → sets). If the last step fails, you get partial data (orphaned workout + exercises).

**Assessment:** Correct. No atomicity.

**Options:**

| Option | Effort | Notes |
|--------|--------|--------|
| **A. Supabase RPC (PostgreSQL function)** | Medium | One `save_workout(payload)` function in DB that does INSERT workouts, exercises, sets in a single transaction. Client calls one RPC. Rollback on any failure. |
| **B. Keep current flow + cleanup** | Low | On failure: delete the created workout (and cascaded exercises) and show error. Requires fetching workout id and calling delete on failure. |
| **C. Accept for MVP** | 0 | Document risk; fix later with A or B. |

**Recommendation:** **A** (RPC) for correctness; **B** as a quick improvement if you don’t want to touch DB yet.

---

## HIGH: N+1 and client-side work (performance)

**Finding:** `getLastExerciseWeights` is called per exercise (e.g. via Intersection Observer); each call hits the API. Plus client-side array processing. Will not scale with history size.

**Assessment:** Correct. N+1 and heavy client work.

**Options:**

| Option | Effort | Notes |
|--------|--------|--------|
| **A. Batch API** | Medium | One function `getLastWeightsForExercises(names: string[])`: one query (e.g. `name = any($1)` or JOIN) returning a map `name → { workingWeight, maxWeight, lastReps }`. Call once when template loads or when accordion opens. |
| **B. Server-side** | Medium | API route or server action that calls Supabase, does aggregation in SQL or in Node, returns only the map. No per-exercise roundtrips from client. |
| **C. Limit + debounce** | Low | Keep per-exercise calls but debounce and limit concurrency (e.g. max 3 in flight). Reduces spike, doesn’t remove N+1. |

**Recommendation:** **A** or **B** (batch/server). **C** only as a short-term mitigation.

---

## MEDIUM: Error message leakage in production

**Finding:** In production the UI still shows part of the original error message (e.g. `errorHandler.ts` line 41: first 100 chars; `supabaseErrorHandler.ts` line 62: sanitized substring).

**Assessment:** Correct. Any server/DB text in the UI can leak internals.

**Options:**

| Option | Effort | Notes |
|--------|--------|--------|
| **A. Generic only in production** | Low | In production: `getErrorMessage` always return `defaultMessage` (or a fixed list of user messages). Never append `error.message`. Log full error server-side or in dev only. |
| **B. Predefined map** | Low | Map known error codes/keywords to user-facing strings; in production return only those. No raw message. |

**Recommendation:** **A** (simplest and safest). Remove the `(${error.message.substring(0, 100)})` and the sanitized substring append in production.

---

## MEDIUM: Lint (1 error + 5 warnings)

**Finding:** Lint fails (e.g. setState in effect, noisy warnings). Type-check passes.

**Assessment:** Worth fixing so CI and local lint are green and rules are respected.

**Concrete points:**

- **setState in effect (useWorkoutState)**  
  The `eslint-disable-next-line react-hooks/exhaustive-deps` is there because we intentionally run only on mount or on `selectedTemplateId`. Options: (1) Add a comment explaining why deps are omitted and keep disable; (2) Refactor so the effect’s dependencies are correct (e.g. wrap load in `useCallback` with proper deps and include it in the effect deps). Prefer (2) if it doesn’t introduce extra requests.

- **Select.tsx, ExerciseAccordion, workoutService**  
  Need the exact rule and line (e.g. “no-unused-vars”, “exhaustive-deps”) to fix without guesswork. Run `npm run lint` and paste the output, or share the 1 error + 5 warnings text.

**Recommendation:** Fix the 1 error first; then either fix the 5 warnings or document and disable with a short comment. No long-term “lint off” for the whole project.

---

## MEDIUM: DB constraints and indexes

**Finding:** No CHECK on `weight`/`reps`; missing indexes on e.g. `sets.exercise_id`, `exercises.workout_id`.

**Assessment:** CHECKs improve integrity; indexes help queries that filter/join on these columns.

**Suggestions:**

- **CHECK constraints** (new migration):
  - `sets`: `weight >= 0` and `reps >= 1` (or `> 0` if you prefer).
  - Optionally `workout_templates.name` length, `workout_template_exercises.sort_order >= 0`, etc., if you want to enforce app rules in DB.
- **Indexes:**
  - `sets(exercise_id)` — already used in JOINs and when loading sets by exercise.
  - `exercises(workout_id)` — for “all exercises for this workout”.

**Recommendation:** Add CHECKs for `weight`/`reps` and the two indexes above in a new migration. Low risk, clear benefit.

---

## LOW: Security headers (CSP, X-XSS-Protection)

**Finding:** No CSP; X-XSS-Protection is deprecated and of limited use.

**Assessment:** CSP is useful for mitigating XSS and injection. X-XSS-Protection is legacy.

**Options:**

| Option | Effort | Notes |
|--------|--------|--------|
| **A. Add CSP** | Medium | Start with report-only or a simple policy (e.g. `default-src 'self'`, allow Supabase, inline scripts if needed). Tune to avoid breaking the app. |
| **B. Remove X-XSS-Protection** | Low | Stops relying on deprecated header; modern browsers use CSP and other mechanisms. |
| **C. Both** | Low–Medium | Remove X-XSS-Protection; add a basic CSP (or CSP report-only). |

**Recommendation:** **B** now; **A** (or C) when you’re ready to test and maintain CSP. Document in README that CSP is not yet enforced if you leave it report-only.

---

## Suggested order of work

1. **Quick wins (same PR or small PRs):**
   - MEDIUM: Production error messages — no raw/sanitized server text in UI.
   - MEDIUM: Lint — fix the 1 error, then the 5 warnings or document + disable.
   - MEDIUM: New migration — CHECKs for `weight`/`reps`, indexes on `sets.exercise_id` and `exercises.workout_id`.
   - LOW: Remove X-XSS-Protection header (and optionally add CSP report-only).

2. **Next (separate tasks):**
   - HIGH: Transactional save (RPC or cleanup on failure).
   - HIGH: Batch/server-side weight hints (remove N+1).

3. **When moving to multi-user or public:**
   - CRITICAL: Auth + RLS (or server-only Supabase access).

If you tell me your priority (e.g. “only quick wins” or “transaction + N+1 first”), I can outline concrete code changes and migration snippets next.
