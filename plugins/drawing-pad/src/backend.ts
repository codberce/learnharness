import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { DEFAULT_SETTINGS, parseColorChange, parseImageScaleChange, parseSettings, type Settings } from "./settings.ts";
import { acceptedPoseKeys } from "./poses.ts";
import {
  sketchInstructions,
  sketchPracticeInstructions,
  sketchProblemDefinition,
  sketchQuestionDefinition,
} from "./sketch-contract.ts";

/** The backend stores preferences only. Editable drawings never leave window memory. */
export function activate(ctx: PluginBackendContext): () => void {
  const file = path.join(ctx.dataDirectory, "settings.json");
  let settings: Settings;
  try { settings = parseSettings(JSON.parse(fs.readFileSync(file, "utf8"))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    settings = { ...DEFAULT_SETTINGS };
  }
  let disposed = false;
  const assertActive = () => {
    if (disposed || ctx.signal.aborted) throw new Error("Drawing Pad is disabled.");
  };
  const get = ctx.handle("get-settings", () => { assertActive(); return { ...settings }; });
  const poses = ctx.handle("get-session-poses", input => {
    assertActive();
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !("sessionId" in input) || typeof input.sessionId !== "string" || !/^[A-Za-z0-9_-]+$/.test(input.sessionId))
      throw new Error("Expected a valid sessionId.");
    const record = ctx.learning.getSession(input.sessionId);
    return { sessionId: input.sessionId, poses: record?.kind === "practice" ? acceptedPoseKeys(record.messages) : [] };
  });
  const persist = (change: Partial<Pick<Settings, "darkInkColor" | "lightInkColor" | "imageScale">>) => {
    assertActive();
    const next = { ...settings, ...change, revision: settings.revision + 1 };
    if (next.darkInkColor === settings.darkInkColor && next.lightInkColor === settings.lightInkColor &&
      next.imageScale === settings.imageScale) return { ...settings };
    if (settings.revision === Number.MAX_SAFE_INTEGER) throw new Error("Settings revision limit reached.");
    fs.mkdirSync(ctx.dataDirectory, { recursive: true });
    const temporary = path.join(ctx.dataDirectory, `.settings-${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, JSON.stringify(next) + "\n", { flag: "wx", mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally { fs.rmSync(temporary, { force: true }); }
    settings = next;
    ctx.events.emit("settings-changed", { ...settings });
    return { ...settings };
  };
  const set = ctx.handle("set-ink-color", input => { assertActive(); return persist(parseColorChange(input)); });
  const scale = ctx.handle("set-image-scale", input => { assertActive(); return persist({ imageScale: parseImageScaleChange(input) }); });
  const ocrLatex = ctx.handle("ocr-latex", async input => {
    assertActive();
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected an image payload for OCR.");
    const rec = input as { imageBase64?: unknown; mimeType?: unknown };
    if (typeof rec.imageBase64 !== "string" || !rec.imageBase64.trim()) throw new Error("imageBase64 is required.");
    const mimeType = rec.mimeType === "image/jpeg" || rec.mimeType === "image/webp" ? rec.mimeType : "image/png";
    if (typeof ctx.inference?.catalog !== "function" || typeof ctx.inference?.complete !== "function") {
      throw new Error("Vision OCR requires host model inference support.");
    }
    const catalog = await ctx.inference.catalog();
    assertActive();
    const modelsList = Array.isArray(catalog.models) ? catalog.models : [];
    const supportsImage = (ref: { provider: string; id: string } | undefined): boolean => {
      if (!ref) return false;
      const entry = modelsList.find((m) => m.provider === ref.provider && m.id === ref.id) as { input?: readonly string[] } | undefined;
      if (!entry || !Array.isArray(entry.input)) return true; // unknown metadata: allow explicit slot
      return entry.input.includes("image");
    };
    const slotCandidates = [
      catalog.slots?.vision?.model,
      catalog.slots?.strong?.model,
      catalog.slots?.cheap?.model,
    ].filter((m): m is { provider: string; id: string } => Boolean(m));
    const preferred =
      slotCandidates.find((m) => supportsImage(m)) ??
      modelsList.find((m) => (m as { input?: readonly string[] }).input?.includes("image")) ??
      slotCandidates[0] ??
      modelsList[0];
    if (!preferred || !supportsImage(preferred)) {
      throw new Error("Configure a vision-capable model in Settings to transcribe handwriting to LaTeX.");
    }
    const msg = await ctx.inference.complete({
      model: { provider: preferred.provider, id: preferred.id },
      purpose: "user",
      context: {
        systemPrompt: "Transcribe handwritten mathematical notation, formulas, and short text from the image into clean LaTeX. Respond with JSON only: {\"latex\":\"...\",\"plainText\":\"...\"}.",
        messages: [{
          role: "user",
          content: [
            { type: "text", text: "Transcribe the handwritten work in this drawing into clean LaTeX and plain text JSON." },
            { type: "image", data: rec.imageBase64, mimeType },
          ],
          timestamp: Date.now(),
        }],
      },
      options: { temperature: 0, maxTokens: 512, timeoutMs: 25000 },
      signal: ctx.signal,
    });
    const raw = Array.isArray(msg?.content)
      ? msg.content.filter((b): b is { type: "text"; text: string } => Boolean(b && b.type === "text" && typeof b.text === "string")).map(b => b.text).join("\n").trim()
      : "";
    const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        const parsed = JSON.parse(match[0]) as { latex?: unknown; plainText?: unknown };
        return {
          ok: true,
          latex: typeof parsed.latex === "string" ? parsed.latex.trim() : "",
          plainText: typeof parsed.plainText === "string" ? parsed.plainText.trim() : "",
        };
      } catch {
        // Fall through to raw text
      }
    }
    return { ok: true, latex: cleaned, plainText: cleaned };
  });
  const unregisterSketchQuestion = typeof ctx.registerQuestionType === "function"
    ? ctx.registerQuestionType(sketchQuestionDefinition)
    : () => {};
  const unregisterSketchProblem = typeof ctx.registerProblemType === "function"
    ? ctx.registerProblemType(sketchProblemDefinition)
    : () => {};
  const unregisterSketchInstructions = typeof ctx.registerInstructions === "function"
    ? ctx.registerInstructions({ agents: ["teacher", "prober"], text: sketchInstructions })
    : () => {};
  const unregisterSketchPracticeInstructions = typeof ctx.registerInstructions === "function"
    ? ctx.registerInstructions({ agents: ["practice"], text: sketchPracticeInstructions })
    : () => {};
  return () => {
    if (disposed) return;
    disposed = true;
    unregisterSketchPracticeInstructions();
    unregisterSketchInstructions();
    unregisterSketchProblem();
    unregisterSketchQuestion();
    get(); set(); scale(); poses(); ocrLatex();
  };
}
