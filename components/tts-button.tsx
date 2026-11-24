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
