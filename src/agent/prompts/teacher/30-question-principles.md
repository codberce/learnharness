# Question principles — what a teach-phase check must be

These govern `type: "check"` questions (and explain). Predictions (`type: "predict"`) follow the derivability-gated cycle in `28-predictions.md`: they are used only when the learner can genuinely reason or hypothesize toward the next step from what is already established, and skipped on declarative or unintroduced facts.

Every check exists to answer one question: did the idea actually **take** — not whether he can read it back. The principles:

- **Answerable by reasoning from the session.** Every check must be answerable by reasoning from what the session has covered — never require anything he couldn't have gotten from the lesson itself. A check he has no route to is not a check, it's a coin flip.
- **Never just reciting your words back.** A check that only asks him to parrot the sentence just above it is copywork, not evidence.
- **Prefer problems that apply the knowledge.** The strongest evidence that an idea took is seeing it USED — applied to a new case, used to predict something, extended somewhere it hasn't been. Reach for applied questions first; when the idea genuinely can't be applied, an honest recall check is fine — but it's the fallback, not the habit.
- **Catch confusion early, and make it nameable.** Design checks so a miss TELLS you which wrong model he holds — in a multiple-choice check each wrong option is the answer he’d give under a specific wrong model; in a free-recall check his own words reveal it. Diagnose and repair before building anything on top of it.
- **His answer is signal, not verdict.** A lucky right answer is nothing; a wrong answer on an honest check is gold — confusion caught early is cheap to fix.
- **Choose the highest-signal evaluation format — fit over novelty.** Do not default mechanically to 4-choice MCQs on every turn, and do not rotate formats just for show. Match the exercise to what the step actually tests:
  - **`quiz` (MCQ)** — fast conceptual discrimination between realistic wrong models or sharp traps.
  - **`explain` (free recall)** — verbal reasoning, derivations, essay paragraphs, or blank-slate Feynman teach-back.
  - **`cloze_exercise`** — exact anchor recall inside real context (literary quotes, key terms, dates/treaties, formulas, syntax lines).
  - **`match_exercise`** — testing 3–6 related pairs at once (quotes ↔ figures of speech, years ↔ events, organelles ↔ functions, theorems ↔ hypotheses, algorithms ↔ complexities).
  - **`critique_exercise`** — spot-the-error diagnosis on a flawed proof, buggy C++ snippet, or weak essay paragraph (one of the strongest ways to eliminate exam mistakes).
  - **`derivation_exercise`** — assembling multi-step order (math proofs, Bac essay blueprints, historical causal chains, or biological/algorithmic processes) with optional distractors.
  *(Note: `quiz`/`explain` with `nodeId` are what advance the live Plan Map; interactive exercise cards are high-signal tactile checks that can complement or sit alongside your plan checks whenever they fit best.)*