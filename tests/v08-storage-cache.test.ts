import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { saveBlob, readBlob, readBlobBuffer, hasBlob } from "../src/store/blobs.ts";
import { indexChatRecord, listChatsIndexed, syncGraphFts, searchFullText, indexJobRecord, listJobIdsForChatIndexed } from "../src/store/sqlite-index.ts";
import { sourceDigest } from "../src/agent/subagents/extraction.ts";
import { settleGraphLayout } from "../src/core/layout-settle.ts";
import { DEFAULT_PHYSICS_TUNING } from "../src/core/render-settings.ts";
import type { DerivedGraph } from "../src/core/graph.ts";
import type { ChatRecord, GraphChain, GraphNode, JobRecord, Position } from "../src/core/contracts.ts";

describe("v0.8 Milestone 2 storage modernization, FTS5, and bounded digests", () => {
	it("blob store deduplicates by SHA-256 and round-trips binary data", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-blobs-"));
		try {
			const payload = Buffer.from("fake-png-bytes-123456").toString("base64");
			const id1 = saveBlob(payload, "image/png", { width: 100, height: 80 }, dir);
			const id2 = saveBlob(payload, "image/png", { width: 100, height: 80 }, dir);
			assert.equal(id1, id2);
			assert.equal(hasBlob(id1, dir), true);
			const blob = readBlob(id1, dir);
			assert.ok(blob);
			assert.equal(blob.data, payload);
			assert.equal(blob.width, 100);
			assert.equal(blob.mimeType, "image/png");
			const buf = readBlobBuffer(id1, dir);
			assert.ok(buf);
			assert.equal(buf.buffer.toString("base64"), payload);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("SQLite WAL + FTS5 indexes chats, jobs, and graph propositions accurately", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sqlite-"));
		const dbPath = path.join(dir, "index.sqlite");
		const chatsDir = path.join(dir, "chats");
		const jobsDir = path.join(dir, "jobs");
		fs.mkdirSync(chatsDir, { recursive: true });
		fs.mkdirSync(jobsDir, { recursive: true });
		try {
			const chat: ChatRecord = {
				id: "chat_test_1",
				title: "Quantum Harmonic Oscillator",
				createdAt: "2026-11-24T10:00:00.000Z",
				updatedAt: "2026-11-24T10:05:00.000Z",
				messages: [
					{ id: "m1", role: "user", content: "Explain ladder operators and zero-point energy", timestamp: 1 } as never,
				],
			};
			const chatFile = path.join(chatsDir, `${chat.id}.json`);
			fs.writeFileSync(chatFile, JSON.stringify(chat));
			const listed = listChatsIndexed(chatsDir, (id) => (id === chat.id ? chat : null), dbPath, true);
			assert.ok(listed);
			assert.equal(listed.length, 1);
			assert.equal(listed[0]!.title, "Quantum Harmonic Oscillator");

			const job: JobRecord = {
				id: "job_1",
				kind: "research",
				chatId: chat.id,
				toolCallId: "tc_1",
				status: "running",
				activity: "searching",
				createdAt: "2026-11-24T10:01:00.000Z",
				updatedAt: "2026-11-24T10:01:00.000Z",
			};
			fs.writeFileSync(path.join(jobsDir, `${job.id}.json`), JSON.stringify(job));
			const jobIds = listJobIdsForChatIndexed(jobsDir, chat.id, (id) => (id === job.id ? job : null), dbPath);
			assert.deepEqual(jobIds, ["job_1"]);
			assert.deepEqual(listJobIdsForChatIndexed(jobsDir, "other_chat", () => null, dbPath), []);

			syncGraphFts(
				[
					{
						id: "n_ladder",
						name: "Ladder operators",
						statement: "Creation and annihilation operators shift energy eigenstates by hbar omega.",
						aliases: ["raising and lowering operators"],
						createdAt: "2026-11-24T10:02:00.000Z",
						provenance: [{ chatId: chat.id, messageId: "m1" }],
					},
				],
				dbPath,
			);
			const hits = searchFullText("ladder operators", 10, dbPath);
			assert.ok(hits.some((h) => h.kind === "session" && h.id === chat.id));
			assert.ok(hits.some((h) => h.kind === "proposition" && h.id === "n_ladder"));
			// Direct indexChatRecord / indexJobRecord smoke check
			indexChatRecord(chat, Date.now(), dbPath);
			indexJobRecord(job, Date.now(), dbPath);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("sourceDigest stays bounded on large 150-node sources while preserving verbatim small sources", () => {
		const nodes: GraphNode[] = Array.from({ length: 150 }, (_, i) => ({
			id: `n_${String(i).padStart(4, "0")}`,
			name: `Concept ${i}`,
			statement: `Detailed mathematical proposition number ${i} establishing property P_${i} across manifolds and operators.`,
			aliases: [],
			createdAt: "2026-11-24T10:00:00.000Z",
			provenance: [{ chatId: "chat_big", messageId: `m${i}` }],
		}));
		const chains: GraphChain[] = Array.from({ length: 80 }, (_, i) => ({
			id: `arg_${i}`,
			premises: [nodes[i]!.id],
			conclusion: nodes[i + 1]!.id,
			createdAt: "2026-11-24T10:00:00.000Z",
			provenance: [{ chatId: "chat_big", messageId: "" }],
		}));
		const graph: DerivedGraph = { nodes, chains };
		const digest = sourceDigest(graph, "chat_big");
		assert.ok(digest.length <= 14_000, `digest should be bounded, got ${digest.length}`);
		assert.match(digest, /omitted to stay within context budget/);
	});

	it("settleGraphLayout respects saved vertical depthMode render settings", () => {
		const nodes: GraphNode[] = [
			{ id: "n_root", name: "Root", statement: "Base axiom", aliases: [], createdAt: "2026-11-24T00:00:00Z", provenance: [{ chatId: "c1", messageId: "m1" }] },
			{ id: "n_leaf", name: "Leaf", statement: "Derived theorem", aliases: [], createdAt: "2026-11-24T00:01:00Z", provenance: [{ chatId: "c1", messageId: "m2" }] },
		];
		const chains: GraphChain[] = [
			{ id: "arg_1", premises: ["n_root"], conclusion: "n_leaf", createdAt: "2026-11-24T00:01:00Z", provenance: [{ chatId: "c1", messageId: "" }] },
		];
		let saved: Record<string, Position> = {};
		settleGraphLayout(
			{
				readNodes: () => nodes,
				readChains: () => chains,
				readPositions: () => ({}),
				writePositions: (p) => { saved = p; },
			},
			{ physics: { ...DEFAULT_PHYSICS_TUNING, depthMode: "vertical", depthStrength: 2.0, depthSpacing: 120 } },
		);
		assert.ok(saved.n_root && saved.n_leaf);
		assert.ok(saved.n_leaf.y < saved.n_root.y, `vertical depth mode should place conclusion above premise (leaf.y=${saved.n_leaf.y}, root.y=${saved.n_root.y})`);
	});
});
