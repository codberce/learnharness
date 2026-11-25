# LearnHarness Fork v0.8 Changelog

All changes on branch `fork/v0.8` built on top of upstream `v0.7.0`.

## Epistemic Engine, Storage & Runtime
- **Derived Epistemic State Engine (`GET /api/epistemic`, `GET /api/practice/daily-queue`):** Computes per-proposition mastery status (`solid`, `decaying`, `fragile`, `misconceived`, `unknown`), FSRS retrievability, calibration gap, downstream blast radius, and interleaved daily practice queues.
- **SQLite WAL + FTS5 Local Index & Full-Text Search (`GET /api/search/fulltext`):** Fast indexed sidebar listing, job queries, and cross-session full-text search alongside the plain-file source of truth.
- **Content-Addressed Binary Blob Store (`GET /api/blobs/[id]`):** Externalizes heavy image/snapshot payloads out of chat JSON files.
- **Delta Sync (`GET /api/chats/[id]?after=<messageId>`):** Incremental transcript polling without re-downloading full chat history.
- **Shared Immutable Prompt Prefix (`Prober → Teacher`):** Places `system-prompt.md` and `shared/*` first so phase transitions preserve provider prompt caches.
- **60-Second Retrieval Warmup:** Injects up to 3 relevant decaying/fragile prior propositions at the start of new teaching sessions.
- **Hybrid Lexical + Semantic Vector Dedup:** Combines BM25 with a 192-dim dense semantic projection (plus optional external `embed` hook) fused via Reciprocal Rank Fusion.
- **Reliability & Security:** SSRF guard on web/PDF fetches, circuit breakers, scrubbed subprocess env, `LH_ACCESS_TOKEN` Bearer/Cookie auth gate, optional AES-256-GCM encryption for `auth.json` (`LH_AUTH_PASSPHRASE`), and Plugin API v2 atomic `ctx.storage` + hot reload (`POST /api/plugins/[id]/reload`).

## Pedagogy, Knowledge Graph & Learning Loop
- **Graph Command Center:** 5 epistemic lenses (*Session*, *Retention*, *Blast Radius*, *Centrality*, *Recency*), lineage tracing, `Shift + Drag` lasso selection, actionable inspector drawer, and Cross-Session Bridge Synthesizer (`GET /api/graph/synthesize-bridges`).
- **Study Command Center Dashboard:** Home toggle between Graph and Dashboard showing mastery distribution, daily due queue, leech alerts, and one-click targeted sessions.
- **Pedagogy Modes:** Adaptive Cadence (`Rigorous` / `Flow`), Feynman Teach-Back sessions, Interactive Derivation Builder (`derivation_exercise`), Obsidian Textbook Compiler (`GET /api/chats/[id]/compile-notes`), and inline per-message **Edit & branch** (`POST /api/chats/[id]/branch`).
- **Voice & Mobile PWA:** Web Speech TTS (*Listen* button on tutor replies), Whisper transcription fallback (`/api/stt/transcribe`), mobile camera work-photo capture, PWA manifest, and mobile bottom navigation.
- **Settings & Accessibility:** General *Interaction & Voice* toggles (Native Tab focus navigation, Enter submits in thinking fields, Read aloud TTS) and Agent controls (Teaching cadence, Extract clarification side-chats, Allow Jina Reader fallback, Compaction model slot).

## Core Plugins v2
- **Flashcards:** FSRS-6 21-parameter coordinate-descent optimizer + custom weight persistence, AI-graded typed recall (*Check with AI*), Leech detection with *Diagnose & Repair* bridge, Undo/Bury/Suspend, and unified file-to-graph import checkbox.
- **Coding Questions:** Zero-dependency isolated JS VM sandbox (`program: "js-sandbox"`), per-problem native command approval gate, pose-time `modelSolution` verification, and `coding_probe` for the Prober agent.
- **Drawing Pad:** Inline `sketch_question`, `sketch_probe`, and `sketch_problem` tools, standalone drawing send without chat text, and vision handwriting-to-LaTeX OCR (`To LaTeX`).

## Environment Variables
| Variable | Purpose |
|---|---|
| `LH_DATA_DIR` | Relocate all mutable chats, graph ledgers, blobs, SQLite index, and settings. |
| `LH_AUTH_FILE` | Path to `auth.json` storing BYOK provider keys. |
| `LH_ACCESS_TOKEN` | Optional Bearer/Cookie authentication gate for remote/LAN/Tailscale access. |
| `LH_AUTH_PASSPHRASE` | Optional passphrase enabling AES-256-GCM encryption at rest for `auth.json`. |
