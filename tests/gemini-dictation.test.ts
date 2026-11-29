import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
	isSilentWav,
	pcm16ToWav,
	refreshGeminiDictationStatus,
	resetGeminiDictationState,
	transcribeWithGeminiBridge,
} from "../src/server/gemini-dictation.ts";

const envBackup = {
	url: process.env.LH_GEMINI_DICTATION_URL,
	key: process.env.LH_GEMINI_DICTATION_KEY,
};

afterEach(() => {
	resetGeminiDictationState();
	if (envBackup.url === undefined) delete process.env.LH_GEMINI_DICTATION_URL;
	else process.env.LH_GEMINI_DICTATION_URL = envBackup.url;
	if (envBackup.key === undefined) delete process.env.LH_GEMINI_DICTATION_KEY;
	else process.env.LH_GEMINI_DICTATION_KEY = envBackup.key;
});

describe("gemini-dictation server bridge client", () => {
	it("wraps raw 16kHz PCM16 into a valid RIFF WAVE header and detects silence vs speech energy", () => {
		const silentPcm = new Uint8Array(16_000 * 2); // 1s of digital zeros
		const silentWav = pcm16ToWav(silentPcm, 16_000);
		assert.equal(silentWav.toString("ascii", 0, 4), "RIFF");
		assert.equal(silentWav.toString("ascii", 8, 12), "WAVE");
		assert.equal(silentWav.readUInt32LE(24), 16_000);
		assert.equal(isSilentWav(silentWav), true);

		const voicedPcm = Buffer.alloc(16_000 * 2);
		for (let i = 0; i < 16_000; i++) {
			voicedPcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 300 * i) / 16_000) * 6000), i * 2);
		}
		const voicedWav = pcm16ToWav(voicedPcm, 16_000);
		assert.equal(isSilentWav(voicedWav), false);
	});

	it("checks availability and sends base64 WAV + language hint to the local bridge", async () => {
		process.env.LH_GEMINI_DICTATION_URL = "http://127.0.0.1:47967/v1/transcribe";
		process.env.LH_GEMINI_DICTATION_KEY = "test-bridge-key";

		const calls: Array<{ url: string; method?: string; auth?: string; body?: Record<string, unknown> }> = [];
		const fakeFetch = async (url: string, init?: RequestInit) => {
			const headers = (init?.headers ?? {}) as Record<string, string>;
			calls.push({
				url,
				method: init?.method,
				auth: headers.authorization,
				body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined,
			});
			if (init?.method === "GET") {
				return Response.json({ available: true, provider: "gemini" });
			}
			return Response.json({ text: "Funcția este injectivă pe domeniul dat." });
		};

		const available = await refreshGeminiDictationStatus(fakeFetch);
		assert.equal(available, true);

		const voicedPcm = Buffer.alloc(8_000 * 2);
		for (let i = 0; i < 8_000; i++) {
			voicedPcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 300 * i) / 16_000) * 5000), i * 2);
		}
		const wav = pcm16ToWav(voicedPcm, 16_000);
		const transcript = await transcribeWithGeminiBridge(wav, "audio/wav", {
			language: "ro",
			fetchFn: fakeFetch,
		});
		assert.equal(transcript, "Funcția este injectivă pe domeniul dat.");
		assert.equal(calls.length, 2);
		assert.equal(calls[1]!.auth, "Bearer test-bridge-key");
		assert.equal(calls[1]!.body?.mimeType, "audio/wav");
		assert.equal(calls[1]!.body?.language, "ro");
	});
});
