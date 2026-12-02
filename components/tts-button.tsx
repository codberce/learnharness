"use client";

import { useCallback, useEffect, useState } from "react";
import { Volume2Icon, VolumeXIcon } from "lucide-react";

/** Strip Markdown/LaTeX syntax into clean readable prose for Web Speech TTS. */
export function stripMarkdownForSpeech(markdown: string): string {
	return markdown
		.replace(/```[\s\S]*?```/g, " code block ")
		.replace(/\$\$[\s\S]*?\$\$/g, " mathematical formula ")
		.replace(/\$([^$\n]+)\$/g, "$1")
		.replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
		.replace(/[#*_>`~]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

const ROMANIAN_DIACRITICS_RE = /[ăâîșțĂÂÎȘȚşţŞŢ]/;
const ROMANIAN_WORDS_RE = /\b(?:este|sunt|pentru|despre|astfel|deoarece|funcția|derivata|integrala|romanul|poezia|personajul|subiectul|baremul)\b/i;

/** Detect Romanian prose so Web Speech TTS selects a Romanian voice instead of reading Romanian in English. */
export function detectSpeechLang(text: string): string | null {
	if (ROMANIAN_DIACRITICS_RE.test(text) || ROMANIAN_WORDS_RE.test(text)) return "ro-RO";
	return null;
}

export function ReadAloudButton({ text }: { text: string }) {
	const [speaking, setSpeaking] = useState(false);
	const [supported, setSupported] = useState(false);

	useEffect(() => {
		setSupported(typeof window !== "undefined" && "speechSynthesis" in window);
		return () => {
			if (typeof window !== "undefined" && "speechSynthesis" in window) {
				window.speechSynthesis.cancel();
			}
		};
	}, []);

	const toggle = useCallback(() => {
		if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
		if (speaking) {
			window.speechSynthesis.cancel();
			setSpeaking(false);
			return;
		}
		const clean = stripMarkdownForSpeech(text);
		if (!clean) return;
		window.speechSynthesis.cancel();
		const utterance = new SpeechSynthesisUtterance(clean);
		const lang = detectSpeechLang(clean);
		if (lang) {
			utterance.lang = lang;
			const voices = window.speechSynthesis.getVoices?.() ?? [];
			const match = voices.find((v) => v.lang?.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase()));
			if (match) utterance.voice = match;
		}
		utterance.rate = 1.02;
		utterance.onend = () => setSpeaking(false);
		utterance.onerror = () => setSpeaking(false);
		setSpeaking(true);
		window.speechSynthesis.speak(utterance);
	}, [speaking, text]);

	if (!supported || !text.trim()) return null;

	return (
		<button
			type="button"
			onClick={toggle}
			aria-label={speaking ? "Stop reading aloud" : "Read aloud"}
			title={speaking ? "Stop reading aloud" : "Read aloud"}
			data-testid="read-aloud-button"
			className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
		>
			{speaking ? <VolumeXIcon className="size-3.5 text-primary" /> : <Volume2Icon className="size-3.5" />}
			<span>{speaking ? "Stop" : "Listen"}</span>
		</button>
	);
}
