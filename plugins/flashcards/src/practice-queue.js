function scanCloze(text) {
  if (typeof text !== 'string' || !text.includes('{{c')) return [];
  const spans = [];
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf('{{c', i);
    if (start === -1) break;
    let p = start + 3, digits = '';
    while (p < text.length && text[p] >= '0' && text[p] <= '9') digits += text[p++];
    if (!digits || text.slice(p, p + 2) !== '::') { i = start + 2; continue; }
    const index = Number(digits), bodyStart = p + 2;
    p = bodyStart;
    let depth = 0, hintSep = -1, closeAt = -1;
    while (p < text.length) {
      if (text[p] === '\\' && p + 1 < text.length) { p += 2; continue; }
      if (text[p] === '{') { depth++; p++; continue; }
      if (text[p] === '}') {
        if (depth > 0) { depth--; p++; continue; }
        if (text[p + 1] === '}') { closeAt = p; break; }
      }
      if (depth === 0 && hintSep === -1 && text[p] === ':' && text[p + 1] === ':') { hintSep = p; p += 2; continue; }
      p++;
    }
    if (closeAt === -1) { i = start + 2; continue; }
    const answer = (hintSep >= 0 ? text.slice(bodyStart, hintSep) : text.slice(bodyStart, closeAt)).trim();
    const hint = hintSep >= 0 ? text.slice(hintSep + 2, closeAt).trim() : '';
    spans.push({ start, end: closeAt + 2, index, answer, hint });
    i = closeAt + 2;
  }
  return spans;
}
export function formatPracticeCue(cue) {
  const spans = scanCloze(cue.question);
  if (!spans.length) return { question: cue.question, answer: cue.answer };
  const activeIdx = cue.clozeIndex ?? null;
  let question = '', filled = '', cursor = 0;
  const targets = [];
  for (const s of spans) {
    question += cue.question.slice(cursor, s.start);
    filled += cue.question.slice(cursor, s.start);
    const active = activeIdx === null || s.index === activeIdx;
    question += active ? `**[${s.hint || '…'}]**` : s.answer;
    filled += active ? `**${s.answer}**` : s.answer;
    if (active && s.answer) targets.push(s.answer);
    cursor = s.end;
  }
  question += cue.question.slice(cursor);
  filled += cue.question.slice(cursor);
  const extra = typeof cue.answer === 'string' ? cue.answer.trim() : '';
  const answer = !extra || extra === targets.join(' · ') || extra === filled ? filled : `${filled}\n\n---\n${extra}`;
  return { question, answer };
}

// Practice is a read-only snapshot, ordered by the saved deck/proposition/cue order.
export function buildPracticeCards(state, scope = {}) {
  if (!state) return [];
  const decks = scope.deckIds === undefined ? null : new Set(scope.deckIds);
  const propositions = scope.propositionIds === undefined ? null : new Set(scope.propositionIds);
  const cues = scope.cueIds === undefined ? null : new Set(scope.cueIds);
  const byId = new Map(state.propositions.filter(p => !p.archived).map(p => [p.id, p]));
  const seen = new Set(), cards = [];
  for (const deck of state.decks) {
    if (decks && !decks.has(deck.id)) continue;
    for (const id of deck.propositionIds) {
      const p = byId.get(id);
      if (!p || (propositions && !propositions.has(id))) continue;
      for (const cue of p.cues) {
        if (cue.deleted || seen.has(cue.id) || (cues && !cues.has(cue.id))) continue;
        seen.add(cue.id);
        const formatted = formatPracticeCue(cue);
        cards.push({ propositionId: p.id, cueId: cue.id, propositionName: p.name, question: formatted.question, answer: formatted.answer });
      }
    }
  }
  return cards;
}
