import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	ACCESS_TOKEN_COOKIE,
	browserAPIRefusal,
	remoteTokenAuthorized,
} from "../src/server/desktop-access.ts";
import { decryptAuthPayload, encryptAuthPayload } from "../src/store/auth.ts";
import { createPluginKeyValueStorage } from "../src/server/plugin-host.ts";
import manifest from "../app/manifest.ts";

describe("v0.8 Milestone 8 Headless Daemon Auth, Encryption, PWA & Plugin API v2", () => {
	it("LH_ACCESS_TOKEN guards both GET and POST requests while preserving zero-config localhost when unset", () => {
		const getReq = new Request("http://localhost:3000/api/chats", { method: "GET" });
		assert.equal(browserAPIRefusal(getReq, {}), undefined);

		const env = { LH_ACCESS_TOKEN: "super-secret-daemon-token-123" };
		assert.ok(browserAPIRefusal(getReq, env)?.includes("API access token required"));

		const bearerReq = new Request("http://localhost:3000/api/chats", {
			method: "GET",
			headers: { Authorization: "Bearer super-secret-daemon-token-123" },
		});
		assert.equal(browserAPIRefusal(bearerReq, env), undefined);

		const cookieReq = new Request("http://localhost:3000/api/chats", {
			method: "POST",
			headers: { Cookie: `${ACCESS_TOKEN_COOKIE}=super-secret-daemon-token-123` },
		});
		assert.equal(browserAPIRefusal(cookieReq, env), undefined);

		const badReq = new Request("http://localhost:3000/api/chats", {
			method: "GET",
			headers: { "x-learnharness-token": "wrong-token" },
		});
		assert.equal(remoteTokenAuthorized(badReq.headers, env), false);
		assert.ok(browserAPIRefusal(badReq, env));

		// Session status GET & login POST /api/auth/session bypass the token gate so the browser can unlock
		const statusReq = new Request("http://localhost:3000/api/auth/session", { method: "GET" });
		assert.equal(browserAPIRefusal(statusReq, env), undefined);
		const loginReq = new Request("http://localhost:3000/api/auth/session", { method: "POST" });
		assert.equal(browserAPIRefusal(loginReq, env), undefined);

		// Tailscale HTTPS reverse proxy: X-Forwarded-Proto: https + allowed host accepts matching https Origin
		const tsEnv = {
			LH_ACCESS_TOKEN: "super-secret-daemon-token-123",
			LH_ALLOWED_HOSTS: "learnharness-pc.tail2c7038.ts.net",
		};
		const tsPost = new Request("http://learnharness-pc.tail2c7038.ts.net:8443/api/auth/session", {
			method: "POST",
			headers: {
				host: "learnharness-pc.tail2c7038.ts.net:8443",
				"x-forwarded-proto": "https",
				origin: "https://learnharness-pc.tail2c7038.ts.net:8443",
				"sec-fetch-site": "same-origin",
			},
		});
		assert.equal(browserAPIRefusal(tsPost, tsEnv), undefined);
		const tsSpoof = new Request("http://learnharness-pc.tail2c7038.ts.net:8443/api/auth/session", {
			method: "POST",
			headers: {
				host: "learnharness-pc.tail2c7038.ts.net:8443",
				"x-forwarded-proto": "https",
				origin: "https://evil.example",
				"sec-fetch-site": "same-origin",
			},
		});
		assert.match(browserAPIRefusal(tsSpoof, tsEnv) ?? "", /Cross-site/);
	});

	it("encryptAuthPayload / decryptAuthPayload round-trips AES-256-GCM and preserves legacy plaintext", () => {
		const plaintext = JSON.stringify({ OPENAI_API_KEY: "sk-test-123", ANTHROPIC_API_KEY: "sk-ant-456" }, null, "\t");
		const encrypted = encryptAuthPayload(plaintext, "correct-horse-battery-staple");
		assert.ok(encrypted.includes('"aes-256-gcm-v1"'));
		assert.ok(!encrypted.includes("sk-test-123"));

		const decrypted = decryptAuthPayload(encrypted, "correct-horse-battery-staple");
		assert.equal(decrypted, plaintext);

		assert.throws(() => decryptAuthPayload(encrypted, "wrong-passphrase"));
		assert.throws(() => decryptAuthPayload(encrypted, undefined));

		// Legacy plaintext passes through cleanly even when a passphrase is set
		assert.equal(decryptAuthPayload(plaintext, "correct-horse-battery-staple"), plaintext);
	});

	it("Plugin API v2 createPluginKeyValueStorage persists atomically across reads", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-kv-"));
		try {
			const storage = createPluginKeyValueStorage(dir);
			assert.deepEqual(storage.keys(), []);
			assert.equal(storage.get("counter"), undefined);

			storage.set("counter", 42);
			storage.set("prefs", { theme: "slate", compact: true });
			assert.equal(storage.get<number>("counter"), 42);
			assert.deepEqual(storage.get("prefs"), { theme: "slate", compact: true });
			assert.deepEqual(storage.keys().sort(), ["counter", "prefs"]);

			// Re-open fresh handle to verify disk persistence
			const reopened = createPluginKeyValueStorage(dir);
			assert.equal(reopened.get<number>("counter"), 42);
			assert.equal(reopened.delete("counter"), true);
			assert.equal(reopened.delete("counter"), false);
			assert.deepEqual(reopened.keys(), ["prefs"]);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("PWA manifest exposes standalone mobile configuration and vector icon", () => {
		const m = manifest();
		assert.equal(m.name, "LearnHarness");
		assert.equal(m.display, "standalone");
		assert.equal(m.start_url, "/");
		assert.ok(Array.isArray(m.icons) && m.icons.length > 0);
	});
});
