import type {
  PluginFrontendContext,
  PluginProblemEditorHandle,
  PluginProblemEditorProps,
  PluginQuestionAnswerState,
  PluginQuestionEditorHandle,
  PluginQuestionEditorProps,
} from "learnharness-plugin-api";
import type { SketchAnswerValue, SketchPayload, SketchQuestionPayload } from "./sketch-contract.ts";

export type OcrLatexFn = (imageBase64: string, mimeType: "image/png") => Promise<{ latex: string; plainText: string }>;

type InlineStroke = { tool: "pen" | "eraser"; points: { x: number; y: number }[] };

function drawGuide(ctx2d: CanvasRenderingContext2D, w: number, h: number, mode: SketchPayload["backgroundGrid"], isDark: boolean) {
  ctx2d.fillStyle = isDark ? "#141414" : "#ffffff";
  ctx2d.fillRect(0, 0, w, h);
  if (mode === "grid" || mode === "axes") {
    ctx2d.strokeStyle = isDark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.08)";
    ctx2d.lineWidth = 1;
    for (let x = 24; x < w; x += 24) {
      ctx2d.beginPath(); ctx2d.moveTo(x, 0); ctx2d.lineTo(x, h); ctx2d.stroke();
    }
    for (let y = 24; y < h; y += 24) {
      ctx2d.beginPath(); ctx2d.moveTo(0, y); ctx2d.lineTo(w, y); ctx2d.stroke();
    }
  }
  if (mode === "axes") {
    ctx2d.strokeStyle = isDark ? "rgba(255,255,255,0.35)" : "rgba(0,0,0,0.35)";
    ctx2d.lineWidth = 1.5;
    ctx2d.beginPath();
    ctx2d.moveTo(0, h / 2); ctx2d.lineTo(w, h / 2);
    ctx2d.moveTo(w / 2, 0); ctx2d.lineTo(w / 2, h);
    ctx2d.stroke();
  }
}

function mountInlineSketch(
  container: HTMLElement,
  props: {
    payload: SketchPayload;
    active: boolean;
    initialValue: PluginQuestionAnswerState;
    signal: AbortSignal;
    onChange: (next: PluginQuestionAnswerState) => void;
    onOcrLatex?: OcrLatexFn;
  },
): PluginQuestionEditorHandle {
  const doc = container.ownerDocument;
  const root = doc.createElement("div");
  root.className = "lh-sketch-editor";

  if (props.payload.promptHints) {
    const hint = doc.createElement("p");
    hint.className = "lh-sketch-hint";
    hint.textContent = props.payload.promptHints;
    root.append(hint);
  }

  const bar = doc.createElement("div");
  bar.className = "lh-sketch-bar";
  let tool: "pen" | "eraser" = "pen";
  let strokes: InlineStroke[] = [];
  let activeStroke: InlineStroke | null = null;
  let active = props.active;
  let disposed = false;

  const mkBtn = (label: string, onClick: () => void) => {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "lh-sketch-btn";
    btn.textContent = label;
    btn.addEventListener("click", onClick);
    return btn;
  };

  const penBtn = mkBtn("Pen", () => { tool = "pen"; syncBtns(); });
  const eraserBtn = mkBtn("Eraser", () => { tool = "eraser"; syncBtns(); });
  const undoBtn = mkBtn("Undo", () => { if (!strokes.length || !active) return; strokes = strokes.slice(0, -1); repaint(); publish(); });
  const clearBtn = mkBtn("Clear", () => { if (!active || (!strokes.length && !restoredBackdrop)) return; strokes = []; restoredBackdrop = null; repaint(); publish(); });
  bar.append(penBtn, eraserBtn, undoBtn, clearBtn);

  let ocrBtn: HTMLButtonElement | null = null;
  const ocrOut = doc.createElement("div");
  ocrOut.className = "lh-sketch-ocr";
  ocrOut.hidden = true;

  const canvas = doc.createElement("canvas");
  canvas.className = "lh-sketch-canvas";
  canvas.width = 640;
  canvas.height = 300;
  canvas.setAttribute("aria-label", "Inline sketch canvas");

  const notesInput = doc.createElement("input");
  notesInput.type = "text";
  notesInput.className = "lh-sketch-notes";
  notesInput.placeholder = "Optional caption or LaTeX notes (not required to submit)";
  let restoredBackdrop: HTMLImageElement | null = null;
  if (props.initialValue.status !== "empty" && props.initialValue.value && typeof props.initialValue.value === "object") {
    const v = props.initialValue.value as Partial<SketchAnswerValue>;
    if (typeof v.notes === "string") notesInput.value = v.notes;
    if (typeof v.imageDataUrl === "string" && v.imageDataUrl.startsWith("data:image/")) {
      const img = new Image();
      img.onload = () => {
        if (!disposed) {
          restoredBackdrop = img;
          repaint();
          syncBtns();
        }
      };
      img.src = v.imageDataUrl;
    }
  }

  const isDarkTheme = () => {
    const html = doc.documentElement;
    return html.classList.contains("dark") || !html.classList.contains("light");
  };

  // Dedicated offscreen ink layer so the Eraser uses `destination-out` on learner ink
  // without ever wiping out the underlying coordinate axes or grid guide lines.
  const inkCanvas = doc.createElement("canvas");
  inkCanvas.width = canvas.width;
  inkCanvas.height = canvas.height;

  const repaint = () => {
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) return;
    const dark = isDarkTheme();
    drawGuide(ctx2d, canvas.width, canvas.height, props.payload.backgroundGrid ?? "none", dark);
    const inkCtx = inkCanvas.getContext("2d");
    if (!inkCtx) {
      if (restoredBackdrop) ctx2d.drawImage(restoredBackdrop, 0, 0, canvas.width, canvas.height);
      return;
    }
    inkCtx.globalCompositeOperation = "source-over";
    inkCtx.clearRect(0, 0, inkCanvas.width, inkCanvas.height);
    if (restoredBackdrop) {
      inkCtx.drawImage(restoredBackdrop, 0, 0, inkCanvas.width, inkCanvas.height);
    }
    for (const s of [...strokes, ...(activeStroke ? [activeStroke] : [])]) {
      if (!s.points.length) continue;
      inkCtx.globalCompositeOperation = s.tool === "eraser" ? "destination-out" : "source-over";
      inkCtx.strokeStyle = s.tool === "eraser" ? "rgba(0,0,0,1)" : (dark ? "#f5f5f5" : "#111111");
      inkCtx.lineWidth = s.tool === "eraser" ? 16 : 2.5;
      inkCtx.lineCap = "round";
      inkCtx.lineJoin = "round";
      inkCtx.beginPath();
      inkCtx.moveTo(s.points[0]!.x, s.points[0]!.y);
      for (let i = 1; i < s.points.length; i++) inkCtx.lineTo(s.points[i]!.x, s.points[i]!.y);
      if (s.points.length === 1) inkCtx.lineTo(s.points[0]!.x + 0.1, s.points[0]!.y + 0.1);
      inkCtx.stroke();
    }
    inkCtx.globalCompositeOperation = "source-over";
    ctx2d.drawImage(inkCanvas, 0, 0);
  };

  const syncBtns = () => {
    penBtn.dataset.active = String(tool === "pen");
    eraserBtn.dataset.active = String(tool === "eraser");
    const hasInk = Boolean(restoredBackdrop) || strokes.some((s) => s.tool === "pen" && s.points.length > 0);
    undoBtn.disabled = !active || !strokes.length;
    clearBtn.disabled = !active || (!strokes.length && !restoredBackdrop);
    if (ocrBtn) ocrBtn.disabled = !active || !hasInk;
    notesInput.disabled = !active;
  };

  const publish = () => {
    if (disposed || props.signal.aborted) return;
    syncBtns();
    const hasInk = Boolean(restoredBackdrop) || strokes.some((s) => s.tool === "pen" && s.points.length > 0);
    if (!hasInk) {
      props.onChange({ status: "empty" });
      return;
    }
    const imageDataUrl = canvas.toDataURL("image/png");
    const notes = notesInput.value.trim();
    props.onChange({
      status: "ready",
      value: notes ? { imageDataUrl, notes } : { imageDataUrl },
    });
  };

  if (props.onOcrLatex) {
    ocrBtn = mkBtn("To LaTeX", async () => {
      if (!active || disposed || !ocrBtn) return;
      const dataUrl = canvas.toDataURL("image/png");
      const base64 = dataUrl.split(",")[1];
      if (!base64) return;
      ocrBtn.disabled = true;
      ocrBtn.textContent = "Reading…";
      ocrOut.hidden = false;
      ocrOut.textContent = "Transcribing handwriting to LaTeX…";
      try {
        const res = await props.onOcrLatex!(base64, "image/png");
        if (disposed) return;
        const text = res.latex || res.plainText;
        ocrOut.textContent = text ? `Recognized: ${text}` : "No legible notation detected.";
        if (text) {
          notesInput.value = notesInput.value.trim() ? `${notesInput.value.trim()} | ${text}` : text;
          publish();
        }
      } catch (err) {
        if (!disposed) ocrOut.textContent = err instanceof Error ? err.message : String(err);
      } finally {
        if (!disposed && ocrBtn) {
          ocrBtn.textContent = "To LaTeX";
          syncBtns();
        }
      }
    });
    bar.append(ocrBtn);
  }

  const coords = (ev: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    const sx = rect.width ? canvas.width / rect.width : 1;
    const sy = rect.height ? canvas.height / rect.height : 1;
    return { x: (ev.clientX - rect.left) * sx, y: (ev.clientY - rect.top) * sy };
  };

  canvas.addEventListener("pointerdown", (ev) => {
    if (!active || disposed || (ev.pointerType === "mouse" && ev.button !== 0)) return;
    ev.preventDefault();
    canvas.setPointerCapture(ev.pointerId);
    activeStroke = { tool, points: [coords(ev)] };
    repaint();
  }, { signal: props.signal });

  canvas.addEventListener("pointermove", (ev) => {
    if (!activeStroke || !active || disposed) return;
    activeStroke.points.push(coords(ev));
    repaint();
  }, { signal: props.signal });

  const endStroke = () => {
    if (!activeStroke) return;
    strokes.push(activeStroke);
    activeStroke = null;
    repaint();
    publish();
  };
  canvas.addEventListener("pointerup", endStroke, { signal: props.signal });
  canvas.addEventListener("pointercancel", endStroke, { signal: props.signal });
  notesInput.addEventListener("input", () => publish(), { signal: props.signal });

  root.append(bar, canvas, ocrOut, notesInput);
  container.append(root);
  repaint();
  syncBtns();

  let themeObserver: MutationObserver | null = null;
  if (typeof MutationObserver !== "undefined") {
    themeObserver = new MutationObserver(() => { if (!disposed) repaint(); });
    themeObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
  }

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    themeObserver?.disconnect();
    themeObserver = null;
    root.remove();
  };
  props.signal.addEventListener("abort", dispose, { once: true });

  return {
    update(next) {
      if (disposed) return;
      active = next.active;
      syncBtns();
    },
    focus() { if (!disposed) canvas.focus(); },
    dispose,
  };
}

export function mountSketchAnswerEditor(
  container: HTMLElement,
  props: PluginQuestionEditorProps<SketchQuestionPayload>,
  onOcrLatex?: OcrLatexFn,
): PluginQuestionEditorHandle {
  return mountInlineSketch(container, {
    payload: props.input.payload,
    active: props.active,
    initialValue: props.answer,
    signal: props.signal,
    onChange: props.onChange,
    onOcrLatex,
  });
}

export function mountSketchSubmissionEditor(
  container: HTMLElement,
  props: PluginProblemEditorProps<SketchPayload>,
  onOcrLatex?: OcrLatexFn,
): PluginProblemEditorHandle {
  const handle = mountInlineSketch(container, {
    payload: props.input.payload,
    active: props.active,
    initialValue: props.submission,
    signal: props.signal,
    onChange: props.onChange,
    onOcrLatex,
  });
  return {
    ...handle,
    update(next) { handle.update({ answer: next.submission, active: next.active }); },
  };
}

export interface SketchAnsweredOptions {
  ui?: Pick<PluginFrontendContext["ui"], "mountMarkdown">;
  question?: string;
  modelSolution?: string;
  footerContainer?: HTMLElement;
}

export function mountSketchAnswered(
  container: HTMLElement,
  value: SketchAnswerValue,
  signal: AbortSignal,
  options?: SketchAnsweredOptions,
): () => void {
  if (signal.aborted) return () => {};
  const doc = container.ownerDocument;
  const cleanups: Array<() => void> = [];
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    for (let i = cleanups.length - 1; i >= 0; i--) {
      try { cleanups[i]!(); } catch {}
    }
    cleanups.length = 0;
  };
  signal.addEventListener("abort", dispose, { once: true });

  const ui = options?.ui;
  if (options?.question && /\S/.test(options.question)) {
    const promptEl = doc.createElement("div");
    promptEl.className = "lh-sketch-prompt";
    container.append(promptEl);
    if (ui) {
      const md = ui.mountMarkdown(promptEl, { text: options.question }, { signal });
      cleanups.push(() => { md.dispose(); promptEl.remove(); });
    } else {
      promptEl.textContent = options.question;
      cleanups.push(() => promptEl.remove());
    }
  }

  const wrap = doc.createElement("div");
  wrap.className = "lh-sketch-answered";
  const img = doc.createElement("img");
  img.src = value.imageDataUrl;
  img.alt = "Submitted sketch";
  img.className = "lh-sketch-img";
  wrap.append(img);
  if (value.notes) {
    const caption = doc.createElement("p");
    caption.className = "lh-sketch-hint";
    caption.textContent = value.notes;
    wrap.append(caption);
  }
  container.append(wrap);
  cleanups.push(() => wrap.remove());

  if (options?.modelSolution && /\S/.test(options.modelSolution)) {
    const target = options.footerContainer ?? container;
    const details = doc.createElement("details");
    details.className = "lh-sketch-solution";
    const summary = doc.createElement("summary");
    summary.textContent = "Model solution";
    const body = doc.createElement("div");
    body.className = "lh-sketch-solution-body";
    details.append(summary, body);
    target.append(details);
    if (ui) {
      const md = ui.mountMarkdown(body, { text: options.modelSolution }, { signal });
      cleanups.push(() => { md.dispose(); details.remove(); });
    } else {
      body.textContent = options.modelSolution;
      cleanups.push(() => details.remove());
    }
  }

  return dispose;
}
