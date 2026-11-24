import { authStore } from "@/src/server";

/**
 * POST /api/stt/transcribe
 *
 * Mobile/LAN speech-to-text fallback that accepts an uploaded audio Blob via
 * multipart/form-data (`audio`, optional `language`) and forwards it to either:
 *   1. A user-configured local Whisper-compatible server (`LH_WHISPER_URL`), OR
 *   2. OpenAI's Whisper transcription endpoint (`OPENAI_API_KEY`).
 *
 * Enables reliable voice dictation on mobile browsers and LAN deployments
 * without requiring a Deepgram streaming key.
 */
export async function POST(req: Request) {
	const localWhisper = process.env.LH_WHISPER_URL?.trim();
	const openaiKey = process.env.OPENAI_API_KEY?.trim() || authStore.authVars().OPENAI_API_KEY?.trim();

	if (!localWhisper && !openaiKey) {
		return Response.json(
			{ error: "Configure LH_WHISPER_URL or OPENAI_API_KEY to use server audio transcription." },
			{ status: 503 },
		);
	}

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

	const language = form.get("language");
	const upstreamForm = new FormData();
	upstreamForm.append("file", audio, "recording.webm");
	upstreamForm.append("model", process.env.LH_WHISPER_MODEL?.trim() || "whisper-1");
	if (typeof language === "string" && language.trim() && language !== "multi") {
		upstreamForm.append("language", language.trim());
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
		return Response.json({ text: typeof payload.text === "string" ? payload.text.trim() : "" });
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return Response.json({ error: `Transcription failed: ${message}` }, { status: 502 });
	}
}
