import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const DEFAULT_BRIDGE_URL = "http://127.0.0.1:47967/v1/transcribe";
const STATUS_TTL_MS = 15_000;
export const MAX_GEMINI_AUDIO_BYTES = 10 * 1024 * 1024;

let cachedReachable: { value: boolean; at: number } | null = null;

function bridgeUrl(): string | null {
	const raw = (process.env.LH_GEMINI_DICTATION_URL ?? DEFAULT_BRIDGE_URL).trim();
	if (!raw) return null;
	try {
		const parsed = new URL(raw);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
		return parsed.toString();
	} catch {
		return null;
	}
}

function bridgeKey(): string | null {
	if (process.env.LH_GEMINI_DICTATION_KEY !== undefined) {
		const inline = process.env.LH_GEMINI_DICTATION_KEY.trim();
		return inline || null;
	}
	const keyFile = process.env.LH_GEMINI_DICTATION_KEY_FILE !== undefined
		? process.env.LH_GEMINI_DICTATION_KEY_FILE.trim()
		: join(homedir(), ".local/share/google-ai-bridge/key");
	if (!keyFile) return null;
	try {
		const value = readFileSync(keyFile, "utf8").trim();
		return value || null;
	} catch {
		return null;
	}
}

function bridgeConfig(): { url: string; key: string } | null {
	const url = bridgeUrl();
	const key = bridgeKey();
	return url && key ? { url, key } : null;
}

export function resetGeminiDictationState(): void {
	cachedReachable = null;
}

export function geminiDictationConfigured(): boolean {
	return bridgeConfig() !== null;
}

export async function refreshGeminiDictationStatus(fetchFn: FetchLike = fetch): Promise<boolean> {
	const config = bridgeConfig();
	if (!config) {
		cachedReachable = { value: false, at: Date.now() };
		return false;
	}
	if (cachedReachable && Date.now() - cachedReachable.at < STATUS_TTL_MS) {
		return cachedReachable.value;
	}
	try {
		const response = await fetchFn(config.url, {
			method: "GET",
			redirect: "error",
			headers: { authorization: `Bearer ${config.key}` },
			signal: AbortSignal.timeout(1_500),
		});
		if (!response.ok) {
			cachedReachable = { value: false, at: Date.now() };
			return false;
		}
		const payload = (await response.json()) as { available?: unknown };
		const ok = payload?.available === true;
		cachedReachable = { value: ok, at: Date.now() };
		return ok;
	} catch {
		cachedReachable = { value: false, at: Date.now() };
		return false;
	}
}

/** Wrap raw 16-bit signed little-endian mono PCM into a standard RIFF WAV buffer. */
export function pcm16ToWav(pcm: Uint8Array, sampleRate = 16_000): Buffer {
	const evenLen = pcm.byteLength - (pcm.byteLength % 2);
	const out = Buffer.allocUnsafe(44 + evenLen);
	out.write("RIFF", 0, "ascii");
	out.writeUInt32LE(36 + evenLen, 4);
	out.write("WAVE", 8, "ascii");
	out.write("fmt ", 12, "ascii");
	out.writeUInt32LE(16, 16);
	out.writeUInt16LE(1, 20); // PCM
	out.writeUInt16LE(1, 22); // mono
	out.writeUInt32LE(sampleRate, 24);
	out.writeUInt32LE(sampleRate * 2, 28);
	out.writeUInt16LE(2, 32);
	out.writeUInt16LE(16, 34);
	out.write("data", 36, "ascii");
	out.writeUInt32LE(evenLen, 40);
	Buffer.from(pcm.buffer, pcm.byteOffset, evenLen).copy(out, 44);
	return out;
}

/** Quick RMS check on 16-bit PCM WAV data to avoid sending pure digital silence. */
export function isSilentWav(wav: Uint8Array): boolean {
	if (wav.byteLength <= 44) return true;
	const buf = Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength);
	if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return false;
	const dataStart = 44;
	const sampleCount = Math.floor((buf.byteLength - dataStart) / 2);
	if (sampleCount < 1600) return true; // < 0.1s at 16kHz
	let sumSq = 0;
	const step = Math.max(1, Math.floor(sampleCount / 4000));
	let sampled = 0;
	for (let i = 0; i < sampleCount; i += step) {
		const s = buf.readInt16LE(dataStart + i * 2) / 32768;
		sumSq += s * s;
		sampled++;
	}
	const rms = Math.sqrt(sumSq / Math.max(1, sampled));
	return rms < 0.0012;
}

export async function transcribeWithGeminiBridge(
	audio: Uint8Array,
	mimeType: string,
	options: { language?: string; signal?: AbortSignal; fetchFn?: FetchLike } = {},
): Promise<string> {
	const config = bridgeConfig();
	if (!config) throw new Error("Local Google AI dictation bridge is not configured.");
	if (audio.byteLength === 0) return "";
	if (audio.byteLength > MAX_GEMINI_AUDIO_BYTES) {
		throw new Error("Audio clip exceeds 10 MB limit.");
	}
	const normalizedMime = mimeType.split(";")[0]?.trim().toLowerCase() || "audio/wav";
	if (normalizedMime === "audio/wav" && isSilentWav(audio)) return "";

	const fetchFn = options.fetchFn ?? fetch;
	const signal = options.signal
		? AbortSignal.any([options.signal, AbortSignal.timeout(65_000)])
		: AbortSignal.timeout(65_000);

	const res = await fetchFn(config.url, {
		method: "POST",
		redirect: "error",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${config.key}`,
		},
		body: JSON.stringify({
			audio: Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength).toString("base64"),
			mimeType: normalizedMime,
			...(options.language && options.language !== "multi" ? { language: options.language } : {}),
		}),
		signal,
	});
	const data = (await res.json().catch(() => ({}))) as { text?: unknown; error?: { message?: string } | string };
	if (!res.ok) {
		const msg = typeof data.error === "string" ? data.error : data.error?.message;
		throw new Error(msg || `Gemini dictation failed (${res.status}).`);
	}
	return typeof data.text === "string" ? data.text.trim() : "";
}
