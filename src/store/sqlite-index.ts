/**
 * SQLite WAL + FTS5 local index (built on Node's native `node:sqlite`, zero native builds).
 *
 * Eliminates:
 *   1. listChats() reading and JSON.parse-ing every multi-MB chat file on disk
 *   2. listJobs(chatId) / recoverStaleJobs() scanning every job file across all chats (O(C * J))
 *   3. Lack of fast cross-session + graph full-text search (FTS5)
 *
 * Durability contract: JSON/JSONL files remain the human-inspectable source of truth.
 * The SQLite index reconciles automatically via file mtime checks so externally added,
 * edited, or deleted JSON files (including test fixtures) always read accurately.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PATHS } from "../../config.ts";
import type { ChatRecord, ChatSummary, GraphNode, JobRecord } from "../core/contracts.ts";
import { activeProblemOf, danglingQuestionOf } from "../core/native-messages.ts";
import { phaseAt3Lh } from "../core/phases.ts";

interface DbHandle {
	db: DatabaseSync;
	dbPath: string;
}

const g = globalThis as typeof globalThis & { __lhSqliteIndex?: Map<string, DbHandle> };
function handles(): Map<string, DbHandle> {
	return (g.__lhSqliteIndex ??= new Map());
}

function openIndex(dbPath = PATHS.indexDb, createIfMissing = true): DatabaseSync | null {
	const resolved = path.resolve(dbPath);
	const existing = handles().get(resolved);
	if (existing) {
		if (!createIfMissing && !fs.existsSync(resolved)) return null;
		return existing.db;
	}
	if (!createIfMissing && !fs.existsSync(resolved)) return null;
	try {
		fs.mkdirSync(path.dirname(resolved), { recursive: true });
		const db = new DatabaseSync(resolved);
		db.exec(`
			PRAGMA journal_mode = WAL;
			PRAGMA synchronous = NORMAL;
			PRAGMA busy_timeout = 5000;
			CREATE TABLE IF NOT EXISTS chat_index (
				id TEXT PRIMARY KEY,
				title TEXT NOT NULL,
				kind TEXT NOT NULL,
				daily INTEGER NOT NULL DEFAULT 0,
				daily_scope TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				message_count INTEGER NOT NULL,
				phase TEXT NOT NULL,
				pending_question INTEGER NOT NULL,
				pending_problem INTEGER NOT NULL,
				mtime_ms REAL NOT NULL
			);
			CREATE TABLE IF NOT EXISTS job_index (
				id TEXT PRIMARY KEY,
				chat_id TEXT NOT NULL,
				tool_call_id TEXT NOT NULL,
				kind TEXT NOT NULL,
				status TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				mtime_ms REAL NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_job_chat ON job_index(chat_id, updated_at DESC);
			CREATE INDEX IF NOT EXISTS idx_job_status ON job_index(status);
			CREATE VIRTUAL TABLE IF NOT EXISTS fts_sessions USING fts5(
				chat_id UNINDEXED,
				title,
				body,
				tokenize='porter unicode61'
			);
			CREATE VIRTUAL TABLE IF NOT EXISTS fts_graph USING fts5(
				node_id UNINDEXED,
				name,
				statement,
				aliases,
				tokenize='porter unicode61'
			);
		`);
		const chatCols = db.prepare(`PRAGMA table_info(chat_index)`).all() as Array<{ name: string }>;
		if (!chatCols.some((c) => c.name === "daily")) {
			db.exec(`ALTER TABLE chat_index ADD COLUMN daily INTEGER NOT NULL DEFAULT 0`);
		}
		if (!chatCols.some((c) => c.name === "daily_scope")) {
			db.exec(`ALTER TABLE chat_index ADD COLUMN daily_scope TEXT`);
		}
		handles().set(resolved, { db, dbPath: resolved });
		return db;
	} catch {
		return null;
	}
}

function extractChatSearchBody(record: ChatRecord): string {
	const chunks: string[] = [];
	for (const m of record.messages) {
		const role = (m as { role?: string }).role;
		if (role === "user") {
			const c = (m as { content?: unknown }).content;
			if (typeof c === "string") chunks.push(c);
			else if (Array.isArray(c)) {
				for (const p of c) {
					if (p && typeof p === "object" && (p as { type?: string }).type === "text" && typeof (p as { text?: unknown }).text === "string") {
						chunks.push((p as { text: string }).text);
					}
				}
			}
		} else if (role === "assistant") {
			const c = (m as { content?: unknown }).content;
			if (Array.isArray(c)) {
				for (const b of c) {
					if (b && typeof b === "object" && (b as { type?: string }).type === "text" && typeof (b as { text?: unknown }).text === "string") {
						chunks.push((b as { text: string }).text);
					}
				}
			}
		} else if (role === "toolResult") {
			const details = (m as { details?: Record<string, unknown> }).details;
			if (typeof details?.thinking === "string") chunks.push(details.thinking);
			if (typeof details?.thinkingWhileReading === "string") chunks.push(details.thinkingWhileReading);
		} else if (role === "custom") {
			const c = (m as { content?: unknown }).content;
			if (typeof c === "string") chunks.push(c);
		}
	}
	return chunks.join("\n").slice(0, 200_000);
}

export function deriveChatSummary(record: ChatRecord): ChatSummary {
	const { messages, tree: _tree, turns: _turns, extractions: _extractions, imageSnapshots: _img, sideChats: _side, ...rest } = record;
	return {
		...rest,
		kind: rest.kind ?? "teach",
		messageCount: messages.length,
		phase: phaseAt3Lh(messages),
		pendingQuestion: danglingQuestionOf(messages) !== null,
		pendingProblem: activeProblemOf(messages) !== null,
	};
}

export function indexChatRecord(record: ChatRecord, mtimeMs: number, dbPath = PATHS.indexDb): void {
	const db = openIndex(dbPath);
	if (!db) return;
	try {
		const summary = deriveChatSummary(record);
		db.prepare(`
			INSERT INTO chat_index (id, title, kind, daily, daily_scope, created_at, updated_at, message_count, phase, pending_question, pending_problem, mtime_ms)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				title = excluded.title,
				kind = excluded.kind,
				daily = excluded.daily,
				daily_scope = excluded.daily_scope,
				created_at = excluded.created_at,
				updated_at = excluded.updated_at,
				message_count = excluded.message_count,
				phase = excluded.phase,
				pending_question = excluded.pending_question,
				pending_problem = excluded.pending_problem,
				mtime_ms = excluded.mtime_ms
		`).run(
			summary.id,
			summary.title,
			summary.kind,
			summary.daily ? 1 : 0,
			summary.dailyScope ?? null,
			summary.createdAt,
			summary.updatedAt,
			summary.messageCount,
			summary.phase,
			summary.pendingQuestion ? 1 : 0,
			summary.pendingProblem ? 1 : 0,
			mtimeMs,
		);
		db.prepare(`DELETE FROM fts_sessions WHERE chat_id = ?`).run(summary.id);
		db.prepare(`INSERT INTO fts_sessions (chat_id, title, body) VALUES (?, ?, ?)`).run(
			summary.id,
			summary.title,
			extractChatSearchBody(record),
		);
	} catch {
		// Index is an accelerator — never break authoritative writes
	}
}

export function removeChatIndex(chatId: string, dbPath = PATHS.indexDb): void {
	const db = openIndex(dbPath);
	if (!db) return;
	try {
		db.prepare(`DELETE FROM chat_index WHERE id = ?`).run(chatId);
		db.prepare(`DELETE FROM fts_sessions WHERE chat_id = ?`).run(chatId);
	} catch {
		// Ignore index errors
	}
}

/** Fast O(stat) sidebar listing: only reads & parses JSON files whose mtime changed. */
export function listChatsIndexed(
	chatsDir: string,
	loadChat: (id: string) => ChatRecord | null,
	dbPath = PATHS.indexDb,
	createIfMissing = false,
): ChatSummary[] | null {
	const db = openIndex(dbPath, createIfMissing);
	if (!db) return null;
	try {
		fs.mkdirSync(chatsDir, { recursive: true });
		const files = fs.readdirSync(/* turbopackIgnore: true */ chatsDir).filter((f) => f.endsWith(".json"));
		const diskIds = new Map<string, number>();
		for (const f of files) {
			const id = f.slice(0, -5);
			try {
				diskIds.set(id, fs.statSync(path.join(/* turbopackIgnore: true */ chatsDir, f)).mtimeMs);
			} catch {
				// File vanished mid-scan
			}
		}

		const rows = db.prepare(`SELECT id, mtime_ms FROM chat_index`).all() as Array<{ id: string; mtime_ms: number }>;
		const indexedMtimes = new Map(rows.map((r) => [r.id, r.mtime_ms]));

		// Prune removed files from index
		for (const id of indexedMtimes.keys()) {
			if (!diskIds.has(id)) {
				db.prepare(`DELETE FROM chat_index WHERE id = ?`).run(id);
				db.prepare(`DELETE FROM fts_sessions WHERE chat_id = ?`).run(id);
			}
		}

		// Re-index new or modified files only
		for (const [id, mtimeMs] of diskIds) {
			const cached = indexedMtimes.get(id);
			if (cached === undefined || Math.abs(cached - mtimeMs) > 0.5) {
				const rec = loadChat(id);
				if (rec) {
					try {
						indexChatRecord(rec, mtimeMs, dbPath);
					} catch {
						// Per-record isolation
					}
				} else if (cached !== undefined) {
					db.prepare(`DELETE FROM chat_index WHERE id = ?`).run(id);
				}
			}
		}

		const result = db.prepare(`
			SELECT id, title, kind, daily, daily_scope, created_at, updated_at, message_count, phase, pending_question, pending_problem
			FROM chat_index
			ORDER BY updated_at DESC
		`).all() as Array<{
			id: string;
			title: string;
			kind: string;
			daily: number;
			daily_scope: string | null;
			created_at: string;
			updated_at: string;
			message_count: number;
			phase: ChatSummary["phase"];
			pending_question: number;
			pending_problem: number;
		}>;

		return result.map((r) => ({
			id: r.id,
			title: r.title,
			kind: r.kind as ChatSummary["kind"],
			...(r.daily === 1 ? { daily: true } : {}),
			...(r.daily_scope ? { dailyScope: r.daily_scope } : {}),
			createdAt: r.created_at,
			updatedAt: r.updated_at,
			messageCount: r.message_count,
			phase: r.phase,
			pendingQuestion: r.pending_question === 1,
			pendingProblem: r.pending_problem === 1,
		}));
	} catch {
		return null;
	}
}

export function indexJobRecord(job: JobRecord, mtimeMs: number, dbPath = PATHS.indexDb): void {
	const db = openIndex(dbPath);
	if (!db) return;
	try {
		db.prepare(`
			INSERT INTO job_index (id, chat_id, tool_call_id, kind, status, updated_at, mtime_ms)
			VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				chat_id = excluded.chat_id,
				tool_call_id = excluded.tool_call_id,
				kind = excluded.kind,
				status = excluded.status,
				updated_at = excluded.updated_at,
				mtime_ms = excluded.mtime_ms
		`).run(job.id, job.chatId, job.toolCallId, job.kind, job.status, job.updatedAt, mtimeMs);
	} catch {
		// Ignore index errors
	}
}

export function removeJobIndex(jobId: string, dbPath = PATHS.indexDb): void {
	const db = openIndex(dbPath);
	if (!db) return;
	try {
		db.prepare(`DELETE FROM job_index WHERE id = ?`).run(jobId);
	} catch {
		// Ignore index errors
	}
}

/** Reconcile jobs directory by mtime and return only job IDs belonging to chatId (O(1) query). */
export function listJobIdsForChatIndexed(
	jobsDir: string,
	chatId: string,
	loadJob: (id: string) => JobRecord | null,
	dbPath = PATHS.indexDb,
	createIfMissing = false,
): string[] | null {
	const db = openIndex(dbPath, createIfMissing);
	if (!db) return null;
	try {
		fs.mkdirSync(jobsDir, { recursive: true });
		const files = fs.readdirSync(/* turbopackIgnore: true */ jobsDir).filter((f) => f.endsWith(".json"));
		const diskIds = new Map<string, number>();
		for (const f of files) {
			const id = f.slice(0, -5);
			try {
				diskIds.set(id, fs.statSync(path.join(/* turbopackIgnore: true */ jobsDir, f)).mtimeMs);
			} catch {
				// vanished
			}
		}
		const rows = db.prepare(`SELECT id, mtime_ms FROM job_index`).all() as Array<{ id: string; mtime_ms: number }>;
		const indexedMtimes = new Map(rows.map((r) => [r.id, r.mtime_ms]));
		for (const id of indexedMtimes.keys()) {
			if (!diskIds.has(id)) db.prepare(`DELETE FROM job_index WHERE id = ?`).run(id);
		}
		for (const [id, mtimeMs] of diskIds) {
			const cached = indexedMtimes.get(id);
			if (cached === undefined || Math.abs(cached - mtimeMs) > 0.5) {
				const job = loadJob(id);
				if (job) indexJobRecord(job, mtimeMs, dbPath);
				else if (cached !== undefined) db.prepare(`DELETE FROM job_index WHERE id = ?`).run(id);
			}
		}
		const matched = db.prepare(`SELECT id FROM job_index WHERE chat_id = ? ORDER BY updated_at DESC`).all(chatId) as Array<{ id: string }>;
		return matched.map((r) => r.id);
	} catch {
		return null;
	}
}

export function syncGraphFts(nodes: readonly GraphNode[], dbPath = PATHS.indexDb): void {
	const db = openIndex(dbPath);
	if (!db) return;
	try {
		db.exec("DELETE FROM fts_graph");
		const stmt = db.prepare(`INSERT INTO fts_graph (node_id, name, statement, aliases) VALUES (?, ?, ?, ?)`);
		for (const n of nodes) {
			stmt.run(n.id, n.name, n.statement, n.aliases.join(" | "));
		}
	} catch {
		// Non-critical
	}
}

export interface FullTextHit {
	kind: "session" | "proposition";
	id: string;
	title: string;
	snippet: string;
	rank: number;
}

function sanitizeFtsQuery(raw: string): string {
	const tokens = raw
		.trim()
		.split(/\s+/)
		.map((t) => t.replace(/[^a-zA-Z0-9_\u00C0-\u024F]/g, ""))
		.filter((t) => t.length > 0);
	if (tokens.length === 0) return "";
	return tokens.map((t) => `"${t}"*`).join(" ");
}

export function searchFullText(query: string, limit = 25, dbPath = PATHS.indexDb): FullTextHit[] {
	const db = openIndex(dbPath);
	if (!db) return [];
	const fts = sanitizeFtsQuery(query);
	if (!fts) return [];
	const hits: FullTextHit[] = [];
	try {
		const sessionRows = db.prepare(`
			SELECT chat_id, title, snippet(fts_sessions, 2, '<mark>', '</mark>', '…', 24) AS snip, bm25(fts_sessions) AS rank
			FROM fts_sessions
			WHERE fts_sessions MATCH ?
			ORDER BY rank
			LIMIT ?
		`).all(fts, limit) as Array<{ chat_id: string; title: string; snip: string; rank: number }>;
		for (const r of sessionRows) {
			hits.push({ kind: "session", id: r.chat_id, title: r.title, snippet: r.snip, rank: r.rank });
		}
		const graphRows = db.prepare(`
			SELECT node_id, name, snippet(fts_graph, 2, '<mark>', '</mark>', '…', 24) AS snip, bm25(fts_graph) AS rank
			FROM fts_graph
			WHERE fts_graph MATCH ?
			ORDER BY rank
			LIMIT ?
		`).all(fts, limit) as Array<{ node_id: string; name: string; snip: string; rank: number }>;
		for (const r of graphRows) {
			hits.push({ kind: "proposition", id: r.node_id, title: r.name, snippet: r.snip, rank: r.rank });
		}
	} catch {
		return [];
	}
	return hits.sort((a, b) => a.rank - b.rank).slice(0, limit);
}
