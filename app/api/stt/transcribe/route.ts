import {
	authStore,
	MAX_GEMINI_AUDIO_BYTES,
	pcm16ToWav,
	refreshGeminiDictationStatus,
	transcribeWithGeminiBridge,
} from "@/src/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/stt/transcribe
 *
 * Reports whether a server-side speech-to-text backend is ready (local Google
 * AI / Gemini subscription bridge, local Whisper server, or OpenAI Whisper).
 */
export async function GET() {
	if (await refreshGeminiDictationStatus()) {
		return Response.json({ available: true, provider: "gemini" });
	}
	if (process.env.LH_WHISPER_URL?.trim()) {
		return Response.json({ available: true, provider: "whisper" });
	}
	if (process.env.OPENAI_API_KEY?.trim() || authStore.authVars().OPENAI_API_KEY?.trim()) {
		return Response.json({ available: true, provider: "openai" });
	}
	return Response.json({ available: false, provider: null });
}

/**
 * POST /api/stt/transcribe
 *
 * Accepts either:
 *   - raw audio body (`Content-Type: audio/wav` or `audio/pcm;rate=16000` with
 *     optional `x-lh-dictation-language` header), OR
 *   - multipart/form-data (`audio` Blob + optional `language` field)
 *
 * Routes transcription to:
 *   1. The local Google AI / Gemini bridge (`google-ai-bridge` `/v1/transcribe`),
 *   2. A user-configured local Whisper-compatible server (`LH_WHISPER_URL`), OR
 *   3. OpenAI's Whisper transcription endpoint (`OPENAI_API_KEY`).
 */
export async function POST(req: Request) {
	const contentType = (req.headers.get("content-type") ?? "").toLowerCase();
	let audioBytes: Uint8Array;
	let mimeType: string;
	let language = (req.headers.get("x-lh-dictation-language") ?? "").trim();

	if (contentType.startsWith("multipart/form-data")) {
		let form: FormData;
		try {
			form = await req.formData();
		} catch {
			return Response.json({ error: "Expected multipart/form-data with an 'audio' file." }, { status: 400 });
		}
		const audio = form.get("audio");
		if (!(audio instanceof Blob) || audio.size === 0) {
			return Response.json({ error: "Missing non-empty 'audio' field." }, { status: 400 });
		}
		if (audio.size > 25 * 1024 * 1024) {
			return Response.json({ error: "Audio clip exceeds 25 MB limit." }, { status: 413 });
		}
		audioBytes = new Uint8Array(await audio.arrayBuffer());
		mimeType = audio.type || "audio/webm";
		const formLang = form.get("language");
		if (typeof formLang === "string" && formLang.trim()) language = formLang.trim();
	} else if (contentType.startsWith("audio/")) {
		const raw = new Uint8Array(await req.arrayBuffer());
		if (raw.byteLength === 0) {
			return Response.json({ error: "Missing audio payload." }, { status: 400 });
		}
		if (raw.byteLength > 25 * 1024 * 1024) {
			return Response.json({ error: "Audio clip exceeds 25 MB limit." }, { status: 413 });
		}
		if (contentType.startsWith("audio/pcm")) {
			const rateMatch = /rate=(\d+)/.exec(contentType);
			const sampleRate = rateMatch ? Math.max(8_000, Math.min(48_000, Number(rateMatch[1]))) : 16_000;
			audioBytes = pcm16ToWav(raw, sampleRate);
			mimeType = "audio/wav";
		} else {
			audioBytes = raw;
			mimeType = contentType.split(";")[0]?.trim() || "audio/wav";
		}
	} else {
		return Response.json({ error: "Expected audio/* or multipart/form-data body." }, { status: 400 });
	}

	// 1. Prefer local Google AI / Gemini bridge when available.
	if (await refreshGeminiDictationStatus()) {
		if (audioBytes.byteLength > MAX_GEMINI_AUDIO_BYTES) {
			return Response.json({ error: "Audio clip exceeds 10 MB limit." }, { status: 413 });
		}
		try {
			const text = await transcribeWithGeminiBridge(audioBytes, mimeType, {
				language: language && language !== "multi" ? language : undefined,
				signal: req.signal,
			});
			return Response.json({ text, provider: "gemini" });
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return Response.json({ error: message }, { status: 502 });
		}
	}

	// 2. Fallback: local Whisper server or OpenAI Whisper API.
	const localWhisper = process.env.LH_WHISPER_URL?.trim();
	const openaiKey = process.env.OPENAI_API_KEY?.trim() || authStore.authVars().OPENAI_API_KEY?.trim();
	if (!localWhisper && !openaiKey) {
		return Response.json(
			{ error: "No dictation backend is available. Connect the local Google AI bridge, Deepgram, or Whisper." },
			{ status: 503 },
		);
	}

	const ext = mimeType.includes("wav") ? "wav" : mimeType.includes("ogg") ? "ogg" : "webm";
	const upstreamForm = new FormData();
	const bodyCopy = new Uint8Array(audioBytes.byteLength);
	bodyCopy.set(audioBytes);
	upstreamForm.append("file", new Blob([bodyCopy], { type: mimeType }), `recording.${ext}`);
	upstreamForm.append("model", process.env.LH_WHISPER_MODEL?.trim() || "whisper-1");
	if (language && language !== "multi") {
		upstreamForm.append("language", language);
	}

	const endpoint = localWhisper || "https://api.openai.com/v1/audio/transcriptions";
	const headers: Record<string, string> = {};
	if (!localWhisper && openaiKey) {
		headers.Authorization = `Bearer ${openaiKey}`;
	}

	try {
		const res = await fetch(endpoint, {
			method: "POST",
			headers,
			body: upstreamForm,
			signal: AbortSignal.timeout(30_000),
		});
		if (!res.ok) {
			const detail = await res.text().catch(() => "");
			return Response.json(
				{ error: `Transcription upstream error (${res.status})`, detail: detail.slice(0, 300) },
				{ status: 502 },
			);
		}
		const payload = (await res.json()) as { text?: string };
		return Response.json({ text: typeof payload.text === "string" ? payload.text.trim() : "", provider: localWhisper ? "whisper" : "openai" });
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return Response.json({ error: `Transcription failed: ${message}` }, { status: 502 });
	}
}
