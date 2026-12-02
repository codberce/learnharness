'use strict';

/**
 * LaTeX-safe, brace-balanced Cloze deletion parser (`{{c1::\frac{a}{b}}}` /
 * `{{c1::answer::hint}}`) with multi-index sibling expansion (`c1`, `c2`, ...)
 * and zero-LLM CSV/TSV/Anki plain-text importer.
 */

/** Scan all `{{cN::body}}` or `{{cN::body::hint}}` spans with brace-depth tracking so LaTeX `}` never breaks parsing. */
function scanClozeSpans(text) {
  if (typeof text !== 'string' || !text.includes('{{c')) return [];
  const spans = [];
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf('{{c', i);
    if (start === -1) break;
    let p = start + 3;
    let digits = '';
    while (p < text.length && text[p] >= '0' && text[p] <= '9') {
      digits += text[p++];
    }
    if (!digits || text.slice(p, p + 2) !== '::') {
      i = start + 2;
      continue;
    }
    const index = Number(digits);
    const bodyStart = p + 2;
    p = bodyStart;
    let braceDepth = 0;
    let hintSep = -1;
    let closeAt = -1;
    while (p < text.length) {
      if (text[p] === '\\' && p + 1 < text.length) {
        p += 2;
        continue;
      }
      if (text[p] === '{') {
        braceDepth++;
        p++;
        continue;
      }
      if (text[p] === '}') {
        if (braceDepth > 0) {
          braceDepth--;
          p++;
          continue;
        }
        if (text[p + 1] === '}') {
          closeAt = p;
          break;
        }
      }
      if (braceDepth === 0 && hintSep === -1 && text[p] === ':' && text[p + 1] === ':') {
        hintSep = p;
        p += 2;
        continue;
      }
      p++;
    }
    if (closeAt === -1) {
      i = start + 2;
      continue;
    }
    const answer = (hintSep >= 0 ? text.slice(bodyStart, hintSep) : text.slice(bodyStart, closeAt)).trim();
    const hint = hintSep >= 0 ? text.slice(hintSep + 2, closeAt).trim() : '';
    spans.push({ start, end: closeAt + 2, index, answer, hint });
    i = closeAt + 2;
  }
  return spans;
}

function isClozeText(text) {
  return scanClozeSpans(text).length > 0;
}

function clozeIndices(text) {
  const spans = scanClozeSpans(text);
  return [...new Set(spans.map(s => s.index))].sort((a, b) => a - b);
}

function renderClozeFront(text, activeIndex = null) {
  const spans = scanClozeSpans(text);
  if (!spans.length) return typeof text === 'string' ? text : '';
  let out = '';
  let cursor = 0;
  for (const s of spans) {
    out += text.slice(cursor, s.start);
    const isActive = activeIndex === null || activeIndex === undefined || s.index === activeIndex;
    if (isActive) {
      out += `**[${s.hint || '…'}]**`;
    } else {
      out += s.answer;
    }
    cursor = s.end;
  }
  out += text.slice(cursor);
  return out;
}

function renderClozeBack(text, activeIndex = null) {
  const spans = scanClozeSpans(text);
  if (!spans.length) return typeof text === 'string' ? text : '';
  let out = '';
  let cursor = 0;
  for (const s of spans) {
    out += text.slice(cursor, s.start);
    const isActive = activeIndex === null || activeIndex === undefined || s.index === activeIndex;
    out += isActive ? `**${s.answer}**` : s.answer;
    cursor = s.end;
  }
  out += text.slice(cursor);
  return out;
}

function extractClozeAnswers(text, activeIndex = null) {
  return scanClozeSpans(text)
    .filter(s => activeIndex === null || activeIndex === undefined || s.index === activeIndex)
    .map(s => s.answer)
    .filter(Boolean);
}

/** Light cleanup for Anki HTML plain-text exports (`<br>`, `<b>`, `<i>`, `&nbsp;`). */
function cleanExportField(raw) {
  return String(raw ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?:div|p)\b[^>]*>/gi, '\n')
    .replace(/<(?:b|strong)\b[^>]*>([\s\S]*?)<\/(?:b|strong)>/gi, '**$1**')
    .replace(/<(?:i|em)\b[^>]*>([\s\S]*?)<\/(?:i|em)>/gi, '*$1*')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .trim();
}

/** RFC-4180 aware delimited row parser (supports quoted newlines and escaped quotes). */
function parseDelimitedRows(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Parse CSV / TSV / Anki plain-text exports into `{ name, question, answer, clozeIndex? }[]`, expanding multi-index clozes into sibling cards. */
function parseDelimitedCards(rawText, format = 'auto') {
  if (typeof rawText !== 'string' || !rawText.trim()) return [];
  const normalized = rawText.replace(/^\uFEFF/, '');
  const lines = normalized.split(/\r?\n/);
  let detectedSep = format === 'tsv' ? '\t' : format === 'csv' ? ',' : null;
  const contentLines = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) {
      const sepMatch = /^#separator:(.+)$/i.exec(trimmed);
      if (sepMatch && format === 'auto') {
        const val = sepMatch[1].trim().toLowerCase();
        if (val === 'tab' || val === '\\t') detectedSep = '\t';
        else if (val === 'comma' || val === ',') detectedSep = ',';
        else if (val === 'semicolon' || val === ';') detectedSep = ';';
      }
      continue;
    }
    contentLines.push(line);
  }
  const body = contentLines.join('\n').trim();
  if (!body) return [];
  if (!detectedSep) {
    const nonEmpty = contentLines.filter(l => l.trim().length > 0);
    const firstNonEmpty = nonEmpty[0] || '';
    if (firstNonEmpty.includes('\t')) detectedSep = '\t';
    else if (firstNonEmpty.includes(';') && !firstNonEmpty.includes(',')) detectedSep = ';';
    else if (
      nonEmpty.length > 0 &&
      nonEmpty.every(l => isClozeText(l)) &&
      !nonEmpty.some(l => /^\s*"[^"]*"\s*,/.test(l))
    ) {
      // Plain 1-column Cloze list (e.g. Romanian sentences with commas):
      // never split prose on commas when every line is a self-contained Cloze card.
      detectedSep = '\t';
    } else {
      detectedSep = ',';
    }
  }
  const rows = parseDelimitedRows(body, detectedSep);
  const cards = [];
  for (let i = 0; i < rows.length; i++) {
    const cols = rows[i].map(cleanExportField);
    if (cols.every(c => !c)) continue;
    const c0 = cols[0] || '';
    const c1 = cols[1] || '';
    if (i === 0 && /^(question|front|intrebare|întrebare|prompt)$/i.test(c0) && /^(answer|back|raspuns|răspuns)$/i.test(c1)) {
      continue;
    }
    if (c0 && isClozeText(c0)) {
      const indices = clozeIndices(c0);
      const baseName = renderClozeBack(c0).replace(/\*\*/g, '').replace(/\s+/g, ' ').slice(0, 66);
      for (const idx of indices) {
        const targets = extractClozeAnswers(c0, idx);
        const extra = c1 && c1 !== targets.join(' · ') ? c1 : '';
        cards.push({
          name: indices.length > 1 ? `${baseName} [c${idx}]` : baseName,
          question: c0,
          answer: extra || targets.join(' · ') || renderClozeBack(c0, idx),
          clozeIndex: idx,
        });
      }
    } else if (c0 && c1) {
      const name = c0.replace(/\s+/g, ' ').slice(0, 72);
      cards.push({ name, question: c0, answer: c1 });
    }
  }
  return cards;
}

module.exports = {
  scanClozeSpans,
  isClozeText,
  clozeIndices,
  renderClozeFront,
  renderClozeBack,
  extractClozeAnswers,
  parseDelimitedCards,
};
