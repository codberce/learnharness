import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import {
	geminiSearchAvailable,
	geminiSearchProvider,
	parseGeminiSearchResults,
	refreshGeminiSearchStatus,
	resetGeminiSearchState,
} from "../src/server/gemini-search.ts";

const savedEnv = {
	url: process.env.LH_GEMINI_SEARCH_URL,
	key: process.env.LH_GEMINI_SEARCH_KEY,
	keyFile: process.env.LH_GEMINI_SEARCH_KEY_FILE,
};

beforeEach(() => {
	resetGeminiSearchState();
	process.env.LH_GEMINI_SEARCH_URL = "http://127.0.0.1:47967/v1/search";
	process.env.LH_GEMINI_SEARCH_KEY = "test-gemini-bridge-key";
	process.env.LH_GEMINI_SEARCH_KEY_FILE = "";
});

afterEach(() => {
	resetGeminiSearchState();
	if (savedEnv.url === undefined) delete process.env.LH_GEMINI_SEARCH_URL; else process.env.LH_GEMINI_SEARCH_URL = savedEnv.url;
	if (savedEnv.key === undefined) delete process.env.LH_GEMINI_SEARCH_KEY; else process.env.LH_GEMINI_SEARCH_KEY = savedEnv.key;
	if (savedEnv.keyFile === undefined) delete process.env.LH_GEMINI_SEARCH_KEY_FILE; else process.env.LH_GEMINI_SEARCH_KEY_FILE = savedEnv.keyFile;
});

test("parseGeminiSearchResults filters unsafe URLs, deduplicates, and clamps count", () => {
	const results = parseGeminiSearchResults({
		results: [
			{ title: "First source", url: "https://example.com/one", snippet: "Line one\nLine two" },
			{ title: "Bad", url: "javascript:alert(1)", snippet: "nope" },
			{ title: "Duplicate", url: "https://example.com/one", snippet: "dup" },
			{ title: "", url: "https://example.com/two", snippet: "Second" },
			{ title: "Third", url: "https://example.com/three", snippet: "Third" },
		],
	}, 2);
	assert.deepEqual(results, [
		{ title: "First source", url: "https://example.com/one", snippet: "Line one Line two" },
		{ title: "https://example.com/two", url: "https://example.com/two", snippet: "Second" },
	]);
	assert.throws(() => parseGeminiSearchResults({ bad: true }, 2), /invalid response/);
});

test("refreshGeminiSearchStatus probes the local bridge and updates availability", async () => {
	assert.equal(geminiSearchAvailable(), true);
	const ok = await refreshGeminiSearchStatus(async (input, init) => {
		assert.equal(input, "http://127.0.0.1:47967/v1/search");
		assert.equal(init.method, "GET");
		assert.equal(new Headers(init.headers).get("authorization"), "Bearer test-gemini-bridge-key");
		return new Response(JSON.stringify({ available: true, provider: "gemini" }), { status: 200 });
	});
	assert.equal(ok, true);
	assert.equal(geminiSearchAvailable(), true);

	const down = await refreshGeminiSearchStatus(async () => {
		throw new Error("ECONNREFUSED");
	});
	assert.equal(down, false);
	assert.equal(geminiSearchAvailable(), false);
});

test("geminiSearchProvider posts query and returns validated results", async () => {
	const provider = geminiSearchProvider(async (input, init) => {
		assert.equal(input, "http://127.0.0.1:47967/v1/search");
		assert.equal(init.method, "POST");
		assert.equal(new Headers(init.headers).get("authorization"), "Bearer test-gemini-bridge-key");
		assert.deepEqual(JSON.parse(String(init.body)), { query: "spectral theorem", count: 3 });
		return new Response(JSON.stringify({
			results: [
				{ title: "Spectral theorem", url: "https://en.wikipedia.org/wiki/Spectral_theorem", snippet: "Linear algebra theorem." },
			],
		}), { status: 200 });
	});
	assert.equal(provider.id, "gemini");
	const hits = await provider.search("spectral theorem", 3);
	assert.deepEqual(hits, [
		{ title: "Spectral theorem", url: "https://en.wikipedia.org/wiki/Spectral_theorem", snippet: "Linear algebra theorem." },
	]);
});

test("geminiSearchProvider reports rate limits and missing credentials cleanly", async () => {
	const limited = geminiSearchProvider(async () => new Response("{}", { status: 429 }));
	await assert.rejects(() => limited.search("test", 2), /usage limit/);

	process.env.LH_GEMINI_SEARCH_KEY = "";
	assert.equal(geminiSearchAvailable(), false);
	await assert.rejects(() => geminiSearchProvider().search("test", 2), /unavailable/);
});
