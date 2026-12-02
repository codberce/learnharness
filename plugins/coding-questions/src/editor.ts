import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers } from "@codemirror/view";
import { standardKeymap, history, historyKeymap, indentMore, insertNewlineAndIndent } from "@codemirror/commands";
import { bracketMatching, indentUnit, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import type { PluginQuestionAnswerState, PluginQuestionEditorHandle, PluginQuestionEditorProps, PluginProblemEditorHandle, PluginProblemEditorProps } from "learnharness-plugin-api";
import { isReady, normalizeLineEndings, type CodingPayload, type CodingQuestionPayload } from "./contract.ts";
import { supportsSyntaxDiagnostics, syntaxDiagnosticsExtension } from "./diagnostics.ts";

import type { CodingTestResult, CodingTests } from "./test-result.ts";

export type DryRunFn = (answer: string, tests: CodingTests, runId?: string) => Promise<CodingTestResult>;
export type CancelDryRunFn = (runId: string) => Promise<void>;

export function findLanguage(name: string): LanguageDescription | null {
  return LanguageDescription.matchLanguageName(languages, name.trim(), false);
}

function codeFromAnswer(answer: PluginQuestionAnswerState): string {
  if (answer.status === "empty") return "";
  if (typeof answer.value !== "string") throw new Error("Coding answers must be strings.");
  return normalizeLineEndings(answer.value);
}

/** Every editor is owned by one host mount; no global editor or plugin draft store. */
function createCodeView(container: HTMLElement, language: string, code: string, active: boolean, onChange?: (code: string) => void) {
  const document = container.ownerDocument;
  const frame = document.createElement("div");
  frame.className = "lh-coding-question";
  const header = document.createElement("div");
  header.className = "lh-coding-question__header";
  const label = document.createElement("span");
  label.textContent = language;
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  header.append(label, status);
  frame.append(header);
  container.append(frame);

  let disposed = false;
  let applyingControlledUpdate = false;
  const editable = new Compartment();
  const languageSupport = new Compartment();
  const reservedKeys = new Set(["Tab", "Shift-Tab", "Enter", "Shift-Enter", "Mod-Enter", "Escape"]);
  const view = new EditorView({
    parent: frame,
    state: EditorState.create({
      doc: normalizeLineEndings(code),
      extensions: [
        lineNumbers(),
        history(),
        drawSelection(),
        bracketMatching(),
        EditorState.tabSize.of(4),
        indentUnit.of("    "),
        syntaxHighlighting(oneDarkHighlightStyle),
        EditorView.contentAttributes.of({ "aria-label": onChange ? "Code answer" : "Submitted code" }),
        editable.of([EditorState.readOnly.of(!active), EditorView.editable.of(active)]),
        languageSupport.of([]),
        keymap.of([...standardKeymap, ...historyKeymap].filter(binding => ![binding.key, binding.mac, binding.win, binding.linux].some(key => key !== undefined && reservedKeys.has(key)))),
        EditorView.updateListener.of(update => {
          if (update.docChanged && !disposed && !applyingControlledUpdate && onChange) onChange(update.state.doc.toString());
        }),
      ],
    }),
  });

  const languageDescription = findLanguage(language);
  if (!languageDescription) status.textContent = "Plain text";
  else {
    status.textContent = "Loading highlighting…";
    void languageDescription.load().then(support => {
      if (disposed) return;
      // Catalog support may include tag insertion, completion keymaps or other
      // editing helpers. Install only its language/parser, never those extras.
      view.dispatch({ effects: languageSupport.reconfigure([
        support.language,
        ...(onChange && supportsSyntaxDiagnostics(languageDescription.name) ? [syntaxDiagnosticsExtension()] : []),
      ]) });
      status.textContent = "";
    }).catch(() => {
      if (!disposed) status.textContent = "Plain text";
    });
  }

  return {
    view,
    update(code: string, nextActive: boolean) {
      if (disposed) return;
      const nextCode = normalizeLineEndings(code);
      const codeChanged = view.state.doc.toString() !== nextCode;
      const activeChanged = active !== nextActive;
      if (!codeChanged && !activeChanged) return;
      applyingControlledUpdate = true;
      try {
        view.dispatch({
          ...(codeChanged ? { changes: { from: 0, to: view.state.doc.length, insert: nextCode } } : {}),
          ...(activeChanged ? { effects: editable.reconfigure([EditorState.readOnly.of(!nextActive), EditorView.editable.of(nextActive)]) } : {}),
        });
        active = nextActive;
      } finally { applyingControlledUpdate = false; }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      view.destroy();
      frame.remove();
    },
  };
}

type CodeEditorProps = Pick<PluginQuestionEditorProps, "answer" | "active" | "signal" | "onChange"> & {
  readonly input: { payload: Pick<CodingPayload, "language" | "starterCode"> & { tests?: CodingTests } };
};

function mountCodeEditor(container: HTMLElement, props: CodeEditorProps, onDryRun?: DryRunFn, onCancelDryRun?: CancelDryRunFn): PluginQuestionEditorHandle {
  let disposed = false;
  let active = props.active;
  const initialCode = props.answer.status === "empty" ? normalizeLineEndings(props.input.payload.starterCode ?? "") : codeFromAnswer(props.answer);
  const publish = (code: string) => {
    if (!disposed && !props.signal.aborted) props.onChange({ status: isReady(code) ? "ready" : "unready", value: code });
  };
  const editor = createCodeView(container, props.input.payload.language, initialCode, active, code => {
    if (active) publish(code);
  });
  // v0.8 Dry-Run ("Run Tests") + Test Inspection Panel before submission
  const doc = container.ownerDocument;
  const tests = props.input.payload.tests;
  let runnerBar: HTMLDivElement | null = null;
  let inspectPanel: HTMLPreElement | null = null;
  let outputPanel: HTMLDivElement | null = null;
  let activeRunId: string | null = null;
  if (tests && onDryRun) {
    const isSandboxed = tests.program === "js-sandbox";
    let nativeApproved = isSandboxed;
    runnerBar = doc.createElement("div");
    runnerBar.className = "lh-coding-runner-bar";
    const runBtn = doc.createElement("button");
    runBtn.type = "button";
    runBtn.className = "lh-coding-runner-btn lh-coding-runner-btn--primary";
    runBtn.textContent = isSandboxed ? "Run tests (sandboxed)" : "Run tests";
    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "lh-coding-runner-btn";
    cancelBtn.textContent = "Cancel";
    cancelBtn.hidden = true;
    const inspectBtn = doc.createElement("button");
    inspectBtn.type = "button";
    inspectBtn.className = "lh-coding-runner-btn";
    inspectBtn.textContent = "Inspect test command";
    const cmdBadge = doc.createElement("span");
    cmdBadge.className = "lh-coding-runner-cmd";
    cmdBadge.textContent = isSandboxed ? "Sandboxed JS VM (isolated)" : `${tests.program} ${tests.args.join(" ")}`.trim();
    runnerBar.append(runBtn, cancelBtn, inspectBtn, cmdBadge);

    inspectPanel = doc.createElement("pre");
    inspectPanel.className = "lh-coding-runner-inspect";
    inspectPanel.hidden = true;
    inspectPanel.textContent = `# Command: ${tests.program} ${tests.args.join(" ")}\n\n${tests.code}`;

    outputPanel = doc.createElement("div");
    outputPanel.className = "lh-coding-runner-output";
    outputPanel.hidden = true;

    cancelBtn.addEventListener("click", () => {
      if (!activeRunId || !onCancelDryRun) return;
      cancelBtn.disabled = true;
      void onCancelDryRun(activeRunId);
    });

    const executeDryRun = async () => {
      if (disposed || !active || !outputPanel) return;
      const runId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `run-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      activeRunId = runId;
      runBtn.disabled = true;
      runBtn.textContent = "Running…";
      if (onCancelDryRun && !isSandboxed) {
        cancelBtn.hidden = false;
        cancelBtn.disabled = false;
      }
      outputPanel.hidden = false;
      outputPanel.innerHTML = "";
      const runningNote = doc.createElement("div");
      runningNote.className = "lh-coding-runner-meta";
      runningNote.textContent = isSandboxed ? "Running in isolated JS sandbox…" : `Running ${tests.program}…`;
      outputPanel.append(runningNote);
      try {
        const res = await onDryRun(editor.view.state.doc.toString(), tests, runId);
        if (disposed) return;
        outputPanel.innerHTML = "";
        const header = doc.createElement("div");
        header.className = `lh-coding-runner-status lh-coding-runner-status--${res.status}`;
        header.textContent =
          res.status === "passed"
            ? "Tests passed (exit 0) — dry run only, submit when ready"
            : res.status === "failed"
              ? `Tests failed (exit ${res.exitCode ?? "?"})`
              : `Error: ${res.message ?? "test runner error"}`;
        outputPanel.append(header);
        if (res.stdout) {
          const outPre = doc.createElement("pre");
          outPre.className = "lh-coding-runner-pre";
          outPre.textContent = res.stdout;
          outputPanel.append(outPre);
        }
        if (res.stderr) {
          const errPre = doc.createElement("pre");
          errPre.className = "lh-coding-runner-pre lh-coding-runner-pre--err";
          errPre.textContent = res.stderr;
          outputPanel.append(errPre);
        }
      } catch (err) {
        if (!disposed && outputPanel) {
          outputPanel.innerHTML = "";
          const errEl = doc.createElement("div");
          errEl.className = "lh-coding-runner-status lh-coding-runner-status--error";
          const msg = err instanceof Error ? err.message : String(err);
          errEl.textContent = /aborted/i.test(msg) ? "Dry run cancelled." : msg;
          outputPanel.append(errEl);
        }
      } finally {
        if (activeRunId === runId) activeRunId = null;
        if (!disposed) {
          cancelBtn.hidden = true;
          cancelBtn.disabled = false;
          runBtn.disabled = !active;
          runBtn.textContent = isSandboxed ? "Run tests (sandboxed)" : "Run tests";
        }
      }
    };

    inspectBtn.addEventListener("click", () => {
      if (!inspectPanel) return;
      inspectPanel.hidden = !inspectPanel.hidden;
      inspectBtn.textContent = inspectPanel.hidden ? "Inspect test command" : "Hide test command";
    });
    runBtn.addEventListener("click", () => {
      if (disposed || !active || !outputPanel) return;
      // Native host commands require an explicit per-problem approval gate before execution.
      if (!nativeApproved) {
        outputPanel.hidden = false;
        outputPanel.innerHTML = "";
        const gate = doc.createElement("div");
        gate.className = "lh-coding-approval-gate";
        const msg = doc.createElement("div");
        msg.className = "lh-coding-runner-meta";
        msg.textContent = `This test runs a native command on your machine: ${tests.program} ${tests.args.join(" ")}`.trim();
        const actions = doc.createElement("div");
        actions.className = "lh-coding-approval-actions";
        const approveBtn = doc.createElement("button");
        approveBtn.type = "button";
        approveBtn.className = "lh-coding-runner-btn lh-coding-runner-btn--primary";
        approveBtn.textContent = "Approve & run";
        const viewBtn = doc.createElement("button");
        viewBtn.type = "button";
        viewBtn.className = "lh-coding-runner-btn";
        viewBtn.textContent = "Inspect script";
        viewBtn.addEventListener("click", () => {
          if (inspectPanel) {
            inspectPanel.hidden = false;
            inspectBtn.textContent = "Hide test command";
          }
        });
        approveBtn.addEventListener("click", () => {
          nativeApproved = true;
          void executeDryRun();
        });
        actions.append(approveBtn, viewBtn);
        gate.append(msg, actions);
        outputPanel.append(gate);
        return;
      }
      void executeDryRun();
    });
    container.append(runnerBar, inspectPanel, outputPanel);
  }
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (activeRunId && onCancelDryRun) {
      const id = activeRunId;
      activeRunId = null;
      void onCancelDryRun(id);
    }
    props.signal.removeEventListener("abort", dispose);
    runnerBar?.remove();
    inspectPanel?.remove();
    outputPanel?.remove();
    editor.dispose();
  };
  if (props.signal.aborted) dispose();
  else {
    props.signal.addEventListener("abort", dispose, { once: true });
    publish(initialCode);
  }
  return {
    update(next) {
      if (disposed) return;
      active = next.active;
      editor.update(codeFromAnswer(next.answer), active);
      const btn = runnerBar?.querySelector<HTMLButtonElement>(".lh-coding-runner-btn--primary");
      if (btn) btn.disabled = !active || activeRunId !== null;
    },
    focus() { if (!disposed && active) editor.view.focus(); },
    handleKeyDown(key) {
      if (disposed || !active || props.signal.aborted) return "pass";
      if (key === "Tab") { indentMore(editor.view); return "handled"; }
      if (key === "Enter" || key === "Shift+Enter") { insertNewlineAndIndent(editor.view); return "handled"; }
      return "pass";
    },
    dispose,
  };
}

export function mountAnswerEditor(container: HTMLElement, props: PluginQuestionEditorProps<CodingQuestionPayload>, onDryRun?: DryRunFn, onCancelDryRun?: CancelDryRunFn): PluginQuestionEditorHandle {
  return mountCodeEditor(container, props, onDryRun, onCancelDryRun);
}

/** Adapt only the public controlled-state vocabulary; no fabricated question identity. */
export function mountSubmissionEditor(container: HTMLElement, props: PluginProblemEditorProps<CodingPayload>, onDryRun?: DryRunFn, onCancelDryRun?: CancelDryRunFn): PluginProblemEditorHandle {
  const handle = mountCodeEditor(container, {
    input: props.input, signal: props.signal, active: props.active,
    answer: props.submission, onChange: props.onChange,
  }, onDryRun, onCancelDryRun);
  return {
    ...handle,
    update(next) { handle.update({ answer: next.submission, active: next.active }); },
  };
}

export function mountAnswered(container: HTMLElement, props: {
  readonly input: { payload: Pick<CodingPayload, "language"> };
  readonly signal: AbortSignal;
  readonly answer: string;
}): () => void {
  const editor = createCodeView(container, props.input.payload.language, props.answer, false);
  const dispose = () => {
    props.signal.removeEventListener("abort", dispose);
    editor.dispose();
  };
  if (props.signal.aborted) dispose();
  else props.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
