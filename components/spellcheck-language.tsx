"use client";

import * as React from "react";
import { resolveSpellcheckTarget, type SpellcheckTarget } from "@/src/core";
import { useDictationLanguage } from "@/components/dictation-preference";

interface SpellcheckContextValue {
	sessionContextText: string;
	setSessionContextText: (text: string) => void;
	preferredLanguage: string | null;
	reportActiveTarget: (ownerId: string, target: SpellcheckTarget | null) => void;
}

const SpellcheckContext = React.createContext<SpellcheckContextValue | null>(null);

function applySpellcheckToHost(target: SpellcheckTarget, lastRef: React.MutableRefObject<string>) {
	const key = `${target.lang}|${target.languages.join(",")}`;
	if (lastRef.current === key) return;
	lastRef.current = key;
	if (typeof document !== "undefined" && document.documentElement) {
		document.documentElement.lang = target.lang;
	}
	if (typeof window !== "undefined") {
		window.lh?.setSpellcheckLanguages?.(target.languages);
	}
}

/**
 * Tracks the active natural language across the current session and focused
 * text boxes, keeping both `<html lang>` (for browser/mobile keyboards) and
 * Electron's live Hunspell spellchecker synchronized with what the learner is
 * writing right now.
 */
export function SpellcheckLanguageProvider({ children }: { children: React.ReactNode }) {
	const [sessionContextText, setSessionContextText] = React.useState("");
	const { language: dictationLanguage } = useDictationLanguage();
	const preferredLanguage = dictationLanguage && dictationLanguage !== "multi" ? dictationLanguage : null;

	const focusedOwnerRef = React.useRef<{ id: string; target: SpellcheckTarget } | null>(null);
	const lastAppliedRef = React.useRef("");
	const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

	const scheduleApply = React.useCallback((target: SpellcheckTarget, immediate = false) => {
		if (timerRef.current !== null) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
		if (immediate) {
			applySpellcheckToHost(target, lastAppliedRef);
			return;
		}
		timerRef.current = setTimeout(() => {
			timerRef.current = null;
			applySpellcheckToHost(target, lastAppliedRef);
		}, 120);
	}, []);

	React.useEffect(() => () => {
		if (timerRef.current !== null) clearTimeout(timerRef.current);
	}, []);

	const sessionTarget = React.useMemo(
		() => resolveSpellcheckTarget({ contextText: sessionContextText, preferredLanguage }),
		[sessionContextText, preferredLanguage],
	);

	// Whenever session context or dictation preference changes (and no focused
	// field has an active override), update the host spellchecker immediately.
	React.useEffect(() => {
		if (focusedOwnerRef.current) return;
		scheduleApply(sessionTarget, true);
	}, [sessionTarget, scheduleApply]);

	const reportActiveTarget = React.useCallback((ownerId: string, target: SpellcheckTarget | null) => {
		if (target === null) {
			if (focusedOwnerRef.current?.id === ownerId) {
				focusedOwnerRef.current = null;
				scheduleApply(sessionTarget, false);
			}
			return;
		}
		const switchedOwner = focusedOwnerRef.current?.id !== ownerId;
		focusedOwnerRef.current = { id: ownerId, target };
		scheduleApply(target, switchedOwner);
	}, [scheduleApply, sessionTarget]);

	const value = React.useMemo<SpellcheckContextValue>(
		() => ({ sessionContextText, setSessionContextText, preferredLanguage, reportActiveTarget }),
		[sessionContextText, preferredLanguage, reportActiveTarget],
	);

	return <SpellcheckContext.Provider value={value}>{children}</SpellcheckContext.Provider>;
}

/** Publish the active session's conversation text so text boxes default to its language before typing. */
export function useSpellcheckSessionContext(sampleText: string) {
	const ctx = React.useContext(SpellcheckContext);
	React.useEffect(() => {
		if (!ctx) return;
		ctx.setSessionContextText(sampleText);
	}, [ctx, sampleText]);
	React.useEffect(() => () => {
		ctx?.setSessionContextText("");
	}, [ctx]);
}

/**
 * Compute the relevant `lang` attribute for a text box and keep Electron's
 * spellchecker aligned while that field is focused. Safe to call without a
 * mounted provider (e.g. isolated unit tests).
 */
export function useFieldSpellcheck(value: string, localContextText?: string) {
	const ctx = React.useContext(SpellcheckContext);
	const ownerId = React.useId();
	const focusedRef = React.useRef(false);

	const contextText = localContextText || ctx?.sessionContextText || "";
	const preferredLanguage = ctx?.preferredLanguage ?? null;

	const target = React.useMemo(
		() => resolveSpellcheckTarget({ text: value, contextText, preferredLanguage }),
		[value, contextText, preferredLanguage],
	);

	React.useEffect(() => {
		if (!ctx || !focusedRef.current) return;
		ctx.reportActiveTarget(ownerId, target);
	}, [ctx, ownerId, target]);

	React.useEffect(() => () => {
		if (focusedRef.current) {
			focusedRef.current = false;
			ctx?.reportActiveTarget(ownerId, null);
		}
	}, [ctx, ownerId]);

	const onSpellcheckFocus = React.useCallback(() => {
		focusedRef.current = true;
		ctx?.reportActiveTarget(ownerId, target);
	}, [ctx, ownerId, target]);

	const onSpellcheckBlur = React.useCallback(() => {
		focusedRef.current = false;
		ctx?.reportActiveTarget(ownerId, null);
	}, [ctx, ownerId]);

	return { lang: target.lang, target, onSpellcheckFocus, onSpellcheckBlur };
}
