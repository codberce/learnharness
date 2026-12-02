'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const scheduler = require('../src/scheduler.cjs');
const {
  isClozeText,
  renderClozeFront,
  renderClozeBack,
  extractClozeAnswers,
  clozeIndices,
  parseDelimitedCards,
} = require('../src/cloze.cjs');

test('cloze parser handles brace-balanced LaTeX and multi-index sibling cues', () => {
  const src = 'Romanul *Ion* de {{c1::Liviu Rebreanu::autor}} a apărut în {{c2::1920}}.';
  assert.equal(isClozeText(src), true);
  assert.equal(isClozeText('Plain question'), false);
  assert.deepEqual(clozeIndices(src), [1, 2]);
  assert.equal(renderClozeFront(src), 'Romanul *Ion* de **[autor]** a apărut în **[…]**.');
  assert.equal(renderClozeFront(src, 1), 'Romanul *Ion* de **[autor]** a apărut în 1920.');
  assert.equal(renderClozeFront(src, 2), 'Romanul *Ion* de Liviu Rebreanu a apărut în **[…]**.');
  assert.equal(renderClozeBack(src, 1), 'Romanul *Ion* de **Liviu Rebreanu** a apărut în 1920.');
  assert.deepEqual(extractClozeAnswers(src), ['Liviu Rebreanu', '1920']);
  assert.deepEqual(extractClozeAnswers(src, 2), ['1920']);

  // Nested LaTeX braces inside cloze deletion
  const latex = 'Formula ariei: {{c1::$\\frac{b \\cdot h}{2}$::fracție}} și integrala {{c2::$\\int_0^1 x^{2}\\,dx = \\frac{1}{3}$}}.';
  assert.equal(renderClozeFront(latex, 1), 'Formula ariei: **[fracție]** și integrala $\\int_0^1 x^{2}\\,dx = \\frac{1}{3}$.');
  assert.equal(renderClozeBack(latex, 1), 'Formula ariei: **$\\frac{b \\cdot h}{2}$** și integrala $\\int_0^1 x^{2}\\,dx = \\frac{1}{3}$.');
  assert.deepEqual(extractClozeAnswers(latex, 2), ['$\\int_0^1 x^{2}\\,dx = \\frac{1}{3}$']);
});

test('delimited CSV/TSV/Anki importer handles tab, comma, Anki headers, HTML cleanup, and multi-index cloze sibling expansion', () => {
  const ankiTsv = [
    '#separator:tab',
    '#html:true',
    'Care este formula lui Leibniz-Newton?\t$\\int_a^b f(x)\\,dx = F(b) - F(a)$',
    '<b>Luceafărul</b> de {{c1::Mihai Eminescu}} a fost publicat în {{c2::1883}}<br>în Almanahul României June.',
  ].join('\n');
  const cards = parseDelimitedCards(ankiTsv);
  assert.equal(cards.length, 3);
  assert.equal(cards[0].question, 'Care este formula lui Leibniz-Newton?');
  assert.equal(cards[0].answer, '$\\int_a^b f(x)\\,dx = F(b) - F(a)$');
  assert.equal(cards[1].clozeIndex, 1);
  assert.equal(cards[1].answer, 'Mihai Eminescu');
  assert.equal(cards[2].clozeIndex, 2);
  assert.equal(cards[2].answer, '1883');

  const csv = 'Question,Answer\n"Definiția, pe scurt, a derivabilității","Există limita finită a raportului incremental"';
  const csvCards = parseDelimitedCards(csv, 'csv');
  assert.equal(csvCards.length, 1);
  assert.equal(csvCards[0].question, 'Definiția, pe scurt, a derivabilității');

  // 1-column plain-text Romanian Cloze list containing commas must NOT split on commas
  const commaCloze = 'Romanul Ion, scris de {{c1::Liviu Rebreanu}}, a apărut în {{c2::1920}}.';
  const commaCards = parseDelimitedCards(commaCloze, 'auto');
  assert.equal(commaCards.length, 2);
  assert.equal(commaCards[0].question, commaCloze);
  assert.equal(commaCards[0].answer, 'Liviu Rebreanu');
  assert.equal(commaCards[0].clozeIndex, 1);
  assert.equal(commaCards[1].question, commaCloze);
  assert.equal(commaCards[1].answer, '1920');
  assert.equal(commaCards[1].clozeIndex, 2);
});

test('FSRS-6 scheduler respects maximumInterval and examDate caps without breaking default ordering', () => {
  const now = Date.UTC(2027, 4, 1, 10, 0, 0); // 2027-05-01
  const mature = {
    due: now,
    stability: 120,
    difficulty: 3.5,
    elapsed_days: 60,
    scheduled_days: 60,
    reps: 8,
    lapses: 0,
    learning_steps: 0,
    state: 2,
    last_review: now - 60 * 86400000,
  };
  const capped = scheduler.rate(mature, 4, now, { retention: 0.9, maximumInterval: 14 });
  assert.ok(capped.scheduled_days <= 14, `expected <= 14, got ${capped.scheduled_days}`);

  // Exam date 22 days away -> cap should leave >= 2 day pre-exam window (<= 20 days)
  const examCapped = scheduler.rate(mature, 4, now, { retention: 0.9, examDate: '2027-05-23' });
  assert.ok(examCapped.scheduled_days <= 20, `expected <= 20 before exam, got ${examCapped.scheduled_days}`);
  assert.ok(examCapped.due < Date.UTC(2027, 4, 23, 8, 0, 0), 'due must land strictly before exam morning');
});

test('manual multi-index cloze gets independent FSRS schedules, prefetch-due admits new cards, and sync-offline-review survives restarts', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const backend = require('../src/backend.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-fc-r3-'));
  const mountBackend = () => {
    const handlers = new Map();
    let disposeFn = () => {};
    backend.activate({
      dataDirectory: dir,
      signal: new AbortController().signal,
      handle(name, fn) { handlers.set(name, fn); return () => handlers.delete(name); },
      events: { emit() {} },
      workers: {
        register() { return () => {}; },
        list() { return []; },
        get() { return null; },
        subscribe() { return () => {}; },
      },
      learning: {
        graph: () => ({ propositions: [], chains: [], sessions: {}, fileSources: {} }),
      },
      cleanup(fn) { disposeFn = fn; },
    });
    return { call: (name, arg) => handlers.get(name)(arg), dispose: () => disposeFn() };
  };

  try {
    const b1 = mountBackend();
    const deckRes = await b1.call('create-deck', { name: 'Română Bac' });
    const deckId = deckRes.decks[0].id;

    // 1. Manual multi-index cloze creates 2 independent propositions with independent schedules
    const created = await b1.call('create-card', {
      deckId,
      name: 'Ion',
      question: 'Romanul *Ion* de {{c1::Liviu Rebreanu}} a apărut în {{c2::1920}}.',
      answer: '',
      requestId: 'req-cloze-1',
    });
    assert.equal(created.propositionIds.length, 2);
    assert.notEqual(created.propositionIds[0], created.propositionIds[1]);

    // 1b. next-review piggybacked prefetch includes upcoming state===0 new cards with real admittingDeckId
    const nextRes = await b1.call('next-review', { deckIds: [deckId] });
    assert.ok(nextRes.ticket, 'first new card ticket returned');
    assert.equal(nextRes.prefetch?.length, 1, 'second new card should be prefetched for offline review');
    assert.notEqual(nextRes.prefetch[0].propositionId, nextRes.ticket.propositionId);

    // 2. prefetch-due sets real admittingDeckId on state===0 cards so rate-review succeeds
    const prefetched = await b1.call('prefetch-due', { deckIds: [deckId] });
    assert.equal(prefetched.items.length, 2);
    const firstItem = prefetched.items[0];
    const secondItem = prefetched.items[1];
    const rated = await b1.call('rate-review', { ticketId: firstItem.id, rating: 3, requestId: 'req-rate-1' });
    assert.equal(rated.ok, true);

    // Simulate full backend restart (all ephemeral in-memory tickets are lost!)
    b1.dispose();
    const b2 = mountBackend();

    // rate-review fails because ticket expired across restart...
    assert.throws(() => b2.call('rate-review', { ticketId: secondItem.id, rating: 4, requestId: 'req-offline-2' }));

    // ...and sync-offline-review durably reconciles it with full idempotency!
    const synced = await b2.call('sync-offline-review', {
      ticketId: secondItem.id,
      propositionId: secondItem.propositionId,
      cueId: secondItem.cueId,
      rating: 4,
      requestId: 'req-offline-2',
      at: Date.now() - 30_000,
    });
    assert.equal(synced.ok, true);
    const syncedDup = await b2.call('sync-offline-review', {
      ticketId: secondItem.id,
      propositionId: secondItem.propositionId,
      cueId: secondItem.cueId,
      rating: 4,
      requestId: 'req-offline-2',
      at: Date.now() - 30_000,
    });
    assert.equal(syncedDup.alreadyApplied, true);
    assert.equal(syncedDup.reviewId, synced.reviewId);

    // 3. Per-deck retention override can lower retention below global default (90% -> 80%)
    await b2.call('save-deck', { id: deckId, retention: 0.8 });
    const stateAfter = await b2.call('get-state');
    assert.equal(stateAfter.decks.find(d => d.id === deckId).retention, 0.8);

    // 4. save-cue reconciles stale clozeIndex and permits blank answer on Cloze edits
    const c2Prop = stateAfter.propositions.find(p => p.id === created.propositionIds[1]);
    const c2Cue = c2Prop.cues[0];
    assert.equal(c2Cue.clozeIndex, 2);
    const editedState = await b2.call('save-cue', {
      propositionId: c2Prop.id,
      cueId: c2Cue.id,
      question: 'Anul publicării romanului *Ion* este {{c1::1920}}.',
      answer: '',
      version: c2Prop.version,
    });
    const editedCue = editedState.propositions.find(p => p.id === c2Prop.id).cues[0];
    assert.equal(editedCue.clozeIndex, 1);
    assert.equal(editedCue.answer, '1920');
    b2.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
