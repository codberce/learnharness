// Page-bound review, using only the public plugin UI and RPC contracts.
const ratings = ["Again", "Hard", "Good", "Easy"];
const ratingOptions = label => {
  const color = `var(--fc-rating-${label.toLowerCase()})`;
  const tint = percent => `color-mix(in srgb, ${color} ${percent}%, transparent)`;
  return { variant: "custom", colors: {
    background: tint(12), text: color, border: tint(55),
    hover: { background: tint(20), border: tint(75) },
    active: { background: tint(28), border: color },
    focusVisible: { border: color, ring: tint(50) },
  } };
};
const message = error => error instanceof Error ? error.message : String(error);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const interval = ms => {
  if (ms < 60000) return `${Math.max(1, Math.round(ms / 1000))}s`;
  if (ms < 3600000) return `${Math.round(ms / 60000)}m`;
  if (ms < 86400000) return `${Math.round(ms / 3600000)}h`;
  return `${Math.round(ms / 86400000)}d`;
};
function lifetime(...parents) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const parent of parents.filter(Boolean)) {
    if (parent.aborted) abort();
    else parent.addEventListener("abort", abort, { once: true });
  }
  controller.signal.addEventListener("abort", () => {
    for (const parent of parents.filter(Boolean)) parent.removeEventListener("abort", abort);
  }, { once: true });
  // Already-aborted parents must not retain listeners on the other parents.
  if (controller.signal.aborted) for (const parent of parents.filter(Boolean)) parent.removeEventListener("abort", abort);
  return controller;
}

const PENDING_RATINGS_KEY = "lh:flashcards-pending-ratings.v1";
const OFFLINE_QUEUE_KEY = "lh:flashcards-offline-queue.v1";
function readOfflineQueue() {
  try {
    const raw = window.localStorage.getItem(OFFLINE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(item => item && typeof item.id === "string" && typeof item.question === "string" && typeof item.answer === "string") : [];
  } catch { return []; }
}
function writeOfflineQueue(items) {
  try {
    if (!items.length) window.localStorage.removeItem(OFFLINE_QUEUE_KEY);
    else window.localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(items.slice(0, 30)));
  } catch {}
}
function itemMatchesScope(item, scope) {
  if (!scope || typeof scope !== "object") return true;
  if (Array.isArray(scope.cueIds) && scope.cueIds.length > 0 && !scope.cueIds.includes(item.cueId)) return false;
  if (Array.isArray(scope.propositionIds) && scope.propositionIds.length > 0 && !scope.propositionIds.includes(item.propositionId)) return false;
  if (Array.isArray(scope.deckIds) && scope.deckIds.length > 0 && Array.isArray(item.deckIds) && !item.deckIds.some(id => scope.deckIds.includes(id))) return false;
  return true;
}
function hasOfflineCard(scope) {
  return readOfflineQueue().some(item => itemMatchesScope(item, scope));
}
function consumeOfflineCard(scope) {
  const queue = readOfflineQueue();
  if (!queue.length) return null;
  const idx = queue.findIndex(item => itemMatchesScope(item, scope));
  if (idx === -1) return null;
  const card = queue[idx];
  const rest = [...queue.slice(0, idx), ...queue.slice(idx + 1)];
  writeOfflineQueue(rest);
  const remaining = rest.filter(item => itemMatchesScope(item, scope)).length;
  return { card, remaining };
}
function readPendingRatings() {
  try {
    const raw = window.localStorage.getItem(PENDING_RATINGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(item => item && typeof item.ticketId === "string" && typeof item.rating === "number" && typeof item.requestId === "string") : [];
  } catch { return []; }
}
function writePendingRatings(list) {
  try {
    if (!list.length) window.localStorage.removeItem(PENDING_RATINGS_KEY);
    else window.localStorage.setItem(PENDING_RATINGS_KEY, JSON.stringify(list));
  } catch {}
}
function isLikelyNetworkError(cause) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const text = message(cause).toLowerCase();
  return text.includes("failed to fetch") || text.includes("network") || text.includes("load failed") || text.includes("aborted") || text.includes("offline");
}

export function createReviewController({ ctx, signal, button, markdown, onRated }) {
  const owner = lifetime(signal, ctx.signal);
  let active = null;
  let flushing = null;
  const flushPendingRatings = async () => {
    if (flushing || owner.signal.aborted) return flushing;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return 0;
    const queue = readPendingRatings();
    if (!queue.length) return 0;
    flushing = (async () => {
      const remaining = [];
      let synced = 0;
      for (const item of queue) {
        try {
          await ctx.call("rate-review", { ticketId: item.ticketId, rating: item.rating, requestId: item.requestId });
          synced++;
        } catch (cause) {
          if (isLikelyNetworkError(cause)) {
            remaining.push(item);
          } else if (item.propositionId && item.cueId) {
            // Ticket expired across restart, plugin reload, or midnight rollover:
            // reconcile durably by (propositionId, cueId, rating, at, requestId).
            try {
              await ctx.call("sync-offline-review", item);
              synced++;
            } catch (syncCause) {
              if (isLikelyNetworkError(syncCause)) remaining.push(item);
            }
          }
        }
      }
      writePendingRatings(remaining);
      if (synced > 0) {
        try { void Promise.resolve(onRated?.()).catch(() => {}); } catch {}
      }
      return synced;
    })().finally(() => { flushing = null; });
    return flushing;
  };
  if (typeof window !== "undefined") {
    const onOnline = () => { void flushPendingRatings(); };
    window.addEventListener("online", onOnline);
    owner.signal.addEventListener("abort", () => window.removeEventListener("online", onOnline), { once: true });
    if (typeof navigator !== "undefined" && navigator.onLine !== false && readPendingRatings().length > 0) {
      void flushPendingRatings();
    }
    try {
      if (window.localStorage.getItem("lh:tts-enabled") === null && typeof fetch === "function") {
        fetch("/api/settings", { cache: "no-store" })
          .then(res => (res.ok ? res.json() : null))
          .then(data => {
            const val = data?.settings?.general?.ttsEnabled ?? data?.general?.ttsEnabled;
            if (typeof val === "boolean") window.localStorage.setItem("lh:tts-enabled", val ? "1" : "0");
          })
          .catch(() => {});
      }
    } catch {}
    if (typeof navigator !== "undefined" && navigator.serviceWorker && typeof navigator.serviceWorker.register === "function") {
      try { void navigator.serviceWorker.register("/sw.js").catch(() => {}); } catch {}
    }
  }
  const dispose = () => { owner.abort(); active?.close(); };
  owner.signal.addEventListener("abort", () => active?.close(), { once: true });

  function present(scope, practiceCards) {
    const practice = practiceCards !== undefined;
    active?.close();
    if (owner.signal.aborted) return;
    const session = lifetime(owner.signal);
    // Progress belongs to the logical session, not a replayable presentation.
    let practiceIndex = 0;
    let handle, closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      session.abort();
      if (active?.close === close) active = null;
      handle?.dispose();
    };
    active = { close };
    const mount = (container, hostSignal) => {
      // A host presentation may remount (including development effect replay).
      // Its lifetime is narrower than the logical review session.
      if (closed || session.signal.aborted || hostSignal.aborted) return;
      const content = lifetime(session.signal, hostSignal);
      const root = el("div", `fc-root fc-review-surface${practice ? " fc-practice-surface" : ""}`);
      root.tabIndex = -1;
      const stage = el("div", "fc-review-stage"), title = el("h2", "fc-review-title");
      stage.tabIndex = -1;
      stage.setAttribute("role", "group");
      stage.setAttribute("aria-label", practice ? "Flashcard practice" : "Flashcard review");
      stage.setAttribute("data-plugin-initial-focus", "");
      title.hidden = true;
      const card = el("div", "fc-review-card"), footer = el("div", "fc-review-footer"), bottom = el("div", "fc-review-bottom");
      const practiceNote = practice ? el("p", "fc-review-meta fc-practice-note", "Practice mode does not change your review schedule.") : null;
      stage.append(title, card, bottom, footer);
      root.append(stage);
      if (practiceNote) root.append(practiceNote);
      container.append(root);
      let cardScope = null, timer = null, revealAction = null, rateAction = null, advanceAction = null, undoAction = null, revealed = false;
      let lastReviewId = null;
      const focusOwned = () => {
        if (!content.signal.aborted && root.contains(document.activeElement)) root.focus({ preventScroll: true });
      };
      const clearWait = () => { if (timer !== null) clearTimeout(timer); timer = null; };
      const cleanup = () => { clearWait(); cardScope?.abort(); root.remove(); };
      content.signal.addEventListener("abort", cleanup, { once: true });
      function reset() {
        // Move focus before removing a currently focused control, never reclaim
        // focus from outside this surface. The permanent heading survives reset.
        if (card.contains(document.activeElement) || footer.contains(document.activeElement) || title.contains(document.activeElement)) focusOwned();
        clearWait(); cardScope?.abort(); cardScope = lifetime(content.signal);
        revealAction = null; rateAction = null; advanceAction = null; undoAction = null; revealed = false;
        title.textContent = ""; title.hidden = true;
        card.hidden = true; card.replaceChildren(); footer.replaceChildren();
        bottom.replaceChildren();
        return cardScope.signal;
      }
      function setCardTitle(text, cs) {
        title.replaceChildren();
        const value = String(text || "");
        if (!value) { title.hidden = true; return; }
        if (/\$|\\\(|\\\[/.test(value)) markdown(title, value, cs);
        else title.textContent = value;
        title.hidden = false;
      }
      function question(ticket, cs, count) {
        card.hidden = false;
        card.dataset.revealed = "0";
        card.style.transform = "";
        card.style.transition = "";
        delete card.dataset.swipe;
        markdown(card, ticket.question, cs);
        const answer = el("div", "fc-answer"), actions = el("div", "fc-actions"), error = el("p", "fc-error");
        error.setAttribute("role", "alert");
        card.append(answer); footer.append(actions, error);
        const touchHint = el("p", "fc-touch-hint", "Tap card to reveal");
        footer.append(touchHint);
        if (count !== undefined) bottom.append(el("p", "fc-review-remaining", count));
        // Tap empty card face to reveal when answer is hidden (ignoring text selection & links).
        card.addEventListener("click", event => {
          if (revealed || cs.aborted) return;
          if (event.target?.closest?.("a,button,input,textarea,select")) return;
          const sel = window.getSelection?.();
          if (sel && String(sel).trim().length > 0) return;
          void revealAction?.();
        }, { signal: cs });
        // Touch horizontal swipe on revealed card: left → Again (1), right → Good (3) / Next.
        let touchStart = null, swiping = false, lastDx = 0;
        card.addEventListener("touchstart", event => {
          if (!revealed || cs.aborted || event.touches.length !== 1) return;
          const t = event.touches[0];
          touchStart = { x: t.clientX, y: t.clientY };
          swiping = false; lastDx = 0;
          card.style.transition = "none";
        }, { passive: true, signal: cs });
        card.addEventListener("touchmove", event => {
          if (!touchStart || !revealed || cs.aborted || event.touches.length !== 1) return;
          const t = event.touches[0];
          const dx = t.clientX - touchStart.x, dy = t.clientY - touchStart.y;
          if (!swiping) {
            if (Math.abs(dx) < 14) return;
            if (Math.abs(dy) * 1.35 > Math.abs(dx)) { touchStart = null; card.style.transition = ""; return; }
            swiping = true;
          }
          lastDx = dx;
          const clamped = Math.max(-140, Math.min(140, dx));
          card.style.transform = `translateX(${clamped * 0.45}px) rotate(${clamped * 0.025}deg)`;
          if (dx > 48) card.dataset.swipe = "good";
          else if (dx < -48 && !practice) card.dataset.swipe = "again";
          else delete card.dataset.swipe;
        }, { passive: true, signal: cs });
        const finishTouch = () => {
          if (!touchStart) return;
          const dx = lastDx, wasSwiping = swiping;
          touchStart = null; swiping = false; lastDx = 0;
          card.style.transition = "transform 160ms ease";
          card.style.transform = "";
          delete card.dataset.swipe;
          if (!wasSwiping || !revealed || cs.aborted) return;
          if (dx > 72) {
            if (practice) advanceAction?.();
            else void rateAction?.(3);
          } else if (dx < -72 && !practice) {
            void rateAction?.(1);
          }
        };
        card.addEventListener("touchend", finishTouch, { passive: true, signal: cs });
        card.addEventListener("touchcancel", finishTouch, { passive: true, signal: cs });
        return { answer, actions, error, touchHint };
      }
      function control(parent, label, action, cs, hint, options = {}) {
        const wrapper = el("div", "fc-rating"); parent.append(wrapper);
        const handle = button(wrapper, label, action, cs, options);
        wrapper.append(el("span", "fc-shortcut", hint));
        return handle;
      }
      function nextPractice() {
        if (content.signal.aborted) return;
        // Capture this presentation's cue so an overlapping stale control cannot
        // reveal consumed material or advance the shared queue a second time.
        const cs = reset(), index = practiceIndex, cue = practiceCards[index];
        if (!cue) { footer.append(el("p", "fc-review-meta", "Practice complete.")); return; }
        const remaining = practiceCards.length - index - 1;
        const { answer, actions, touchHint } = question(cue, cs, `${remaining} ${remaining === 1 ? 'card' : 'cards'} remaining`);
        let revealButton;
        revealAction = () => {
          if (revealed || cs.aborted || index !== practiceIndex) return;
          focusOwned(); revealed = true;
          card.dataset.revealed = "1";
          touchHint.textContent = "Swipe → for next card";
          setCardTitle(cue.propositionName, cs);
          markdown(answer, cue.answer, cs);
          revealButton.dispose(); actions.replaceChildren();
          advanceAction = () => {
            if (cs.aborted || !revealed || index !== practiceIndex) return;
            focusOwned(); practiceIndex++; nextPractice();
          };
          control(actions, "Next", () => advanceAction?.(), cs, "Space", { variant: "outline" });
        };
        revealButton = control(actions, "Reveal answer", () => revealAction?.(), cs, "Space", { variant: "outline" });
      }
      const retry = (parent, cs) => button(parent, "Retry next card", nextReview, cs);
      async function nextReview() {
        if (content.signal.aborted) return;
        const pending = reset();
        footer.append(el("p", "fc-review-meta", "Loading next card…"));
        let offlineItem = null;
        try {
          if (readPendingRatings().length > 0) await flushPendingRatings();
          if (pending.aborted) return;
          let result;
          try {
            result = await ctx.call("next-review", scope);
            if (Array.isArray(result?.prefetch) && result.prefetch.length > 0) {
              writeOfflineQueue(result.prefetch);
            }
          } catch (cause) {
            if (isLikelyNetworkError(cause)) {
              const cached = consumeOfflineCard(scope);
              if (cached) {
                offlineItem = cached.card;
                result = { ticket: cached.card, remaining: cached.remaining };
              } else {
                throw cause;
              }
            } else {
              throw cause;
            }
          }
          if (pending.aborted) return;
          const cs = reset();
          if (!result.ticket) {
            footer.append(el("p", "fc-review-meta", result.nextDue ? `No cards ready. Next due ${new Date(result.nextDue).toLocaleString()}.` : "No cards due in this selection."));
            if (result.nextDue) {
              const arm = () => {
                if (cs.aborted) return;
                const delay = result.nextDue - Date.now();
                timer = setTimeout(() => { timer = null; if (cs.aborted) return; if (delay > 2147483647) arm(); else void nextReview(); }, Math.min(2147483647, Math.max(100, delay)));
              };
              arm();
            }
            return;
          }
          const ticket = result.ticket;
          const { answer, actions, error, touchHint } = question(ticket, cs, result.remaining === undefined ? undefined : `${result.remaining} ready${offlineItem ? " (offline)" : ""}`);
          if (lastReviewId) {
            undoAction = async () => {
              if (!lastReviewId || cs.aborted) return;
              const targetId = lastReviewId;
              lastReviewId = null;
              try {
                await ctx.call("undo-review", { reviewId: targetId });
                try { void Promise.resolve(onRated?.()).catch(() => {}); } catch {}
                if (!cs.aborted) await nextReview();
              } catch (cause) {
                error.textContent = message(cause);
              }
            };
          }
          let revealButton, retryButton, revealBusy = false, ratingBusy = false;
          const requests = new Map();
          const failed = cause => {
            if (cs.aborted) return;
            error.textContent = message(cause);
            if (!retryButton) retryButton = retry(footer, cs);
          };
          // Quiet collapsed-by-default typed recall mounted lazily in footer so card text stays pure.
          let typedWrap = null, typedInput = null, typedActions = null, checkBtn = null;
          const utils = el("div", "fc-review-utils");
          const typeToggle = el("button", "fc-util-btn", "Type answer");
          typeToggle.type = "button";
          utils.append(typeToggle);
          // Opt-in Read Aloud TTS when general.ttsEnabled is active (supports Romanian ro-RO voices).
          let revealedAnswerText = "";
          if (typeof window !== "undefined" && "speechSynthesis" in window) {
            let ttsOn = false;
            try { ttsOn = window.localStorage.getItem("lh:tts-enabled") === "1"; } catch {}
            if (ttsOn) {
              const ttsBtn = el("button", "fc-util-btn", "Read aloud");
              ttsBtn.type = "button";
              let speaking = false;
              const stripForSpeech = s => String(s || "")
                .replace(/```[\s\S]*?```/g, " code block ")
                .replace(/\$\$[\s\S]*?\$\$/g, " formula ")
                .replace(/\$([^$\n]+)\$/g, "$1")
                .replace(/[#*_>`~]/g, " ")
                .replace(/\s+/g, " ")
                .trim();
              const stopTts = () => {
                try { window.speechSynthesis.cancel(); } catch {}
                speaking = false;
                ttsBtn.textContent = "Read aloud";
              };
              cs.addEventListener("abort", stopTts, { once: true });
              ttsBtn.addEventListener("click", () => {
                if (speaking) { stopTts(); return; }
                const spoken = stripForSpeech(revealedAnswerText ? `${ticket.question}. ${revealedAnswerText}` : ticket.question);
                if (!spoken) return;
                window.speechSynthesis.cancel();
                const u = new SpeechSynthesisUtterance(spoken);
                if (/[ăâîșțĂÂÎȘȚşţŞŢ]|\b(?:este|sunt|pentru|despre|funcția|derivata|integrala|romanul|poezia|personajul)\b/i.test(spoken)) {
                  u.lang = "ro-RO";
                  const voices = typeof window.speechSynthesis.getVoices === "function" ? window.speechSynthesis.getVoices() : [];
                  const ro = voices.find(v => /^ro\b/i.test(v.lang));
                  if (ro) u.voice = ro;
                }
                u.onend = () => { speaking = false; ttsBtn.textContent = "Read aloud"; };
                u.onerror = () => { speaking = false; ttsBtn.textContent = "Read aloud"; };
                speaking = true;
                ttsBtn.textContent = "Stop reading";
                window.speechSynthesis.speak(u);
              }, { signal: cs });
              utils.append(ttsBtn);
            }
          }
          footer.insertBefore(utils, touchHint);
          const ensureTypedWrap = () => {
            if (typedWrap) return;
            typedWrap = el("div", "fc-typed-recall-wrap");
            typedWrap.style.width = "100%";
            typedInput = el("textarea", "fc-input fc-typed-recall");
            typedInput.rows = 2;
            typedInput.placeholder = "Type your recall… (Enter checks, Shift+Enter newline)";
            typedActions = el("div", "fc-typed-recall-actions");
            checkBtn = el("button", "fc-util-btn", "Check answer");
            checkBtn.type = "button";
            typedActions.append(checkBtn);
            typedWrap.append(typedInput, typedActions);
            checkBtn.addEventListener("click", () => { void submitTypedRecall(); }, { signal: cs });
            typedInput.addEventListener("keydown", event => {
              if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
                event.preventDefault();
                void submitTypedRecall();
              }
            }, { signal: cs });
            footer.insertBefore(typedWrap, actions);
          };
          const submitTypedRecall = async () => {
            if (revealBusy || revealed || cs.aborted || !typedInput) return;
            const typedAnswer = typedInput.value.trim();
            if (!typedAnswer) { typedInput.focus(); return; }
            revealBusy = true;
            if (checkBtn) checkBtn.disabled = true;
            typedInput.disabled = true;
            typeToggle.disabled = true;
            revealButton.update({ disabled: true });
            error.textContent = "";
            let gradeResult = null;
            try {
              gradeResult = await ctx.call("grade-typed-recall", { ticketId: ticket.id, typedAnswer });
            } catch (cause) {
              if (!cs.aborted) error.textContent = message(cause);
            }
            revealBusy = false;
            if (!cs.aborted && !revealed) {
              await revealAction(gradeResult);
            }
          };
          typeToggle.addEventListener("click", () => {
            if (revealed || cs.aborted) return;
            if (!typedWrap) {
              ensureTypedWrap();
              typeToggle.textContent = "Hide input";
              typedInput.focus();
            } else {
              typedWrap.hidden = !typedWrap.hidden;
              typeToggle.textContent = typedWrap.hidden ? "Type answer" : "Hide input";
              if (!typedWrap.hidden) typedInput.focus();
            }
          }, { signal: cs });

          revealAction = async (gradeResult = null) => {
            if (revealBusy || revealed || cs.aborted) return;
            focusOwned();
            revealBusy = true; revealButton.update({ disabled: true });
            typeToggle.disabled = true;
            try {
              const result = offlineItem
                ? { answer: offlineItem.answer, intervals: offlineItem.intervals || { 1: 600000, 2: 86400000, 3: 86400000, 4: 345600000 } }
                : await ctx.call("reveal-review", { ticketId: ticket.id });
              if (cs.aborted) return;
              revealed = true; error.textContent = "";
              card.dataset.revealed = "1";
              touchHint.textContent = "Swipe ← Again · → Good";
              setCardTitle(ticket.propositionName, cs);
              if (typedWrap) {
                if (!typedInput?.value.trim()) typedWrap.remove();
                else { typedInput.readOnly = true; if (typedActions) typedActions.hidden = true; }
              }
              typeToggle.remove();
              if (utils.children.length === 0) utils.remove();
              if (gradeResult && gradeResult.feedback) {
                const verdictLabel = gradeResult.verdict === "correct" ? "Correct" : gradeResult.verdict === "partial" ? "Partial" : "Missed";
                const banner = el("div", "fc-grade-feedback", `${verdictLabel}: ${gradeResult.feedback}`);
                banner.dataset.verdict = gradeResult.verdict || "partial";
                footer.insertBefore(banner, actions);
              }
              revealedAnswerText = typeof result.answer === "string" ? result.answer : "";
              markdown(answer, result.answer, cs);
              focusOwned();
              revealButton.dispose(); actions.replaceChildren();
              const ratingButtons = [];
              rateAction = async rating => {
                if (ratingBusy || cs.aborted) return;
                focusOwned();
                ratingBusy = true;
                ratingButtons.forEach(handle => handle.update({ disabled: true }));
                if (!requests.has(rating)) requests.set(rating, crypto.randomUUID());
                const reqId = requests.get(rating);
                const payload = {
                  ticketId: ticket.id,
                  propositionId: ticket.propositionId,
                  cueId: ticket.cueId,
                  rating,
                  requestId: reqId,
                  at: Date.now(),
                };
                let accepted = false;
                try {
                  // Do not cancel accepted work when the view closes. A transport
                  // retry of the same rating uses the exact same request identity.
                  const graded = await ctx.call("rate-review", { ticketId: ticket.id, rating, requestId: reqId });
                  lastReviewId = graded?.reviewId ?? null;
                  accepted = true;
                } catch (cause) {
                  if (!isLikelyNetworkError(cause) && offlineItem && ticket.propositionId && ticket.cueId) {
                    // Reconnected after server restart or day rollover while viewing a prefetched offline card:
                    // reconcile durably via sync-offline-review instead of failing on an expired ticket.
                    try {
                      const synced = await ctx.call("sync-offline-review", payload);
                      lastReviewId = synced?.reviewId ?? null;
                      accepted = true;
                    } catch (syncCause) {
                      if (isLikelyNetworkError(syncCause)) {
                        const existing = readPendingRatings();
                        if (!existing.some(item => item.requestId === reqId)) {
                          existing.push(payload);
                          writePendingRatings(existing);
                        }
                        accepted = true;
                        if (!cs.aborted) {
                          if (hasOfflineCard(scope)) await nextReview();
                          else {
                            reset();
                            const doneMsg = el("p", "fc-review-meta", "Offline — all cached cards reviewed. Ratings are saved locally and will sync automatically on reconnect.");
                            doneMsg.setAttribute("role", "status");
                            footer.append(doneMsg);
                          }
                        }
                        return;
                      }
                      failed(syncCause);
                      return;
                    }
                  } else if (isLikelyNetworkError(cause)) {
                    const existing = readPendingRatings();
                    if (!existing.some(item => item.requestId === reqId)) {
                      existing.push(payload);
                      writePendingRatings(existing);
                    }
                    accepted = true;
                    if (!cs.aborted) {
                      if (hasOfflineCard(scope)) {
                        await nextReview();
                      } else {
                        reset();
                        const doneMsg = el("p", "fc-review-meta", "Offline — all cached cards reviewed. Ratings are saved locally and will sync automatically on reconnect.");
                        doneMsg.setAttribute("role", "status");
                        footer.append(doneMsg);
                      }
                    }
                    return;
                  } else {
                    failed(cause);
                    return;
                  }
                } finally {
                  ratingBusy = false;
                  if (!cs.aborted && !accepted) ratingButtons.forEach(handle => handle.update({ disabled: false }));
                }
                // Refresh is independent of whether this surface still exists.
                try { void Promise.resolve(onRated?.()).catch(() => {}); } catch { /* A refresh cannot undo an accepted grade. */ }
                if (!cs.aborted) await nextReview();
              };
              const suggested = gradeResult?.suggestedRating;
              ratings.forEach((label, index) => {
                const handle = control(actions, `${label} · ${interval(result.intervals[index + 1])}`, () => rateAction?.(index + 1), cs, String(index + 1), ratingOptions(label));
                if (suggested === index + 1 && actions.lastElementChild) {
                  actions.lastElementChild.dataset.suggested = "1";
                }
                ratingButtons.push(handle);
              });
            } catch (cause) { failed(cause); }
            finally {
              revealBusy = false;
              if (!cs.aborted && !revealed) {
                revealButton.update({ disabled: false });
                if (checkBtn) checkBtn.disabled = false;
                if (typedInput) typedInput.disabled = false;
                typeToggle.disabled = false;
              }
            }
          };
          revealButton = control(actions, "Reveal answer", () => revealAction?.(), cs, "Space", { variant: "outline" });
        } catch (cause) {
          if (pending.aborted) return;
          const cs = reset();
          const error = el("p", "fc-error", message(cause)); error.setAttribute("role", "alert"); footer.append(error);
          retry(footer, cs);
        }
      }
      const keydown = event => {
        const target = event.target;
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || target?.closest?.("input,textarea,select,a,[contenteditable]:not([contenteditable=false])")) return;
        const space = event.code === "Space" || event.key === " ";
        // No Space chord may activate our scheduled rating controls, including
        // modified or repeated events. Editors and IME retain their own keys.
        if (!practice && revealed && space && target?.closest?.(".fc-rating")) { event.preventDefault(); return; }
        if (!practice && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "z" && undoAction) {
          event.preventDefault();
          void undoAction();
          return;
        }
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        // Unmodified scheduled Space reveals only, never rates.
        if (!practice && revealed && space) { event.preventDefault(); return; }
        if (event.repeat || target?.closest?.("button")) return;
        if (space) {
          event.preventDefault();
          if (!revealed) void revealAction?.();
          else if (practice) advanceAction?.();
        } else if (!practice && revealed && /^[1-4]$/.test(event.key)) {
          event.preventDefault(); void rateAction?.(Number(event.key));
        }
      };
      root.addEventListener("keydown", keydown);
      content.signal.addEventListener("abort", () => root.removeEventListener("keydown", keydown), { once: true });
      if (practice) nextPractice(); else void nextReview();
      return () => content.abort();
    };
    try {
      // Capture the active page now, never after awaiting a review RPC. Content
      // can mount either during this call or later; it owns starting the request.
      handle = ctx.ui.openSurface({ title: practice ? "Flashcard practice" : "Flashcard review", background: "dimmed", content: mount, onClose: close }, { signal: session.signal });
      if (closed) handle.dispose();
    } catch (cause) { close(); throw cause; }
  }
  const prefetch = async (scope = {}) => {
    if (owner.signal.aborted) return 0;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return 0;
    try {
      const res = await ctx.call("prefetch-due", scope);
      if (!owner.signal.aborted && Array.isArray(res?.items) && res.items.length > 0) {
        writeOfflineQueue(res.items);
        return res.items.length;
      }
    } catch { /* best-effort offline prefetch */ }
    return 0;
  };
  return { open: scope => present(scope), openPractice: cards => present(undefined, cards), prefetch, dispose };
}
