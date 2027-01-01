// Ear training: hear (and see) a random m7, 7 or maj7 chord, find the note
// you're asked for (the 3rd, the 7th, a guide tone or any chord tone), then
// press Answer to see it coloured and hear it on its own.

import { CHORDS, ROOTS, spell, readableRoot, rootLabel, noteLabel } from './theory.js';
import { playSteps, stopSteps } from './player.js';

const VF = Vex.Flow;
const STORE = 'jazzlicks.ear';

const QUALITIES = [['m7', 'm7'], ['7', '7'], ['maj7', 'maj7']];
const TARGETS = {
  third: { label: '3rds', degrees: [1] },
  seventh: { label: '7ths', degrees: [3] },
  guide: { label: 'Guide tones (3 & 7)', degrees: [1, 3] },
  tones: { label: 'Chord tones (1 3 5 7)', degrees: [0, 1, 2, 3] },
};
const SHOW = [['all', 'Name + notes'], ['notes', 'Notes only'], ['name', 'Name only'], ['none', 'Ear only']];
const DEGREE_NAME = ['root', '3rd', '5th', '7th'];
const ANSWER_COLOR = '#d9480f';
const OTHER_COLOR = '#8a857c';

const DEFAULTS = { qualities: ['m7', '7', 'maj7'], target: 'guide', show: 'all', inversions: false, instrument: 'piano', auto: true };
function prefs() {
  try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(STORE)) || {}) }; } catch (e) { return { ...DEFAULTS }; }
}
function setPrefs(patch) {
  try { localStorage.setItem(STORE, JSON.stringify({ ...prefs(), ...patch })); } catch (e) { /* ignore */ }
}

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'html') e.innerHTML = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
}

// ---------------------------------------------------------------- questions

/** A random question for these settings (seeded by Math.random). */
export function makeQuestion(p, last = null) {
  const quals = p.qualities.length ? p.qualities : DEFAULTS.qualities;
  let q;
  for (let tries = 0; tries < 8; tries++) {
    const quality = quals[Math.floor(Math.random() * quals.length)];
    const chord = CHORDS.find((c) => c.id === quality);
    const steps = chord.tones.map(([semis, gen]) => [semis, gen]);
    const root = readableRoot(ROOTS[Math.floor(Math.random() * 12)], steps);
    const degrees = TARGETS[p.target]?.degrees || TARGETS.guide.degrees;
    const ask = degrees[Math.floor(Math.random() * degrees.length)];
    // Root position, or an inversion: move the lowest notes up an octave.
    const inv = p.inversions ? Math.floor(Math.random() * 4) : 0;
    const notes = chord.tones.map(([semis, gen, label], k) => {
      const n = spell(root, semis, gen, 4);
      if (k < inv) { n.oct += 1; n.midi += 12; }
      return { ...n, degree: k, label };
    }).sort((a, b) => a.midi - b.midi);
    q = { root, quality, symbol: `${rootLabel(root)}${quality}`, notes, ask, inv };
    if (!last || q.symbol !== last.symbol || q.ask !== last.ask) break;
  }
  return q;
}

const target = (q) => q.notes.find((n) => n.degree === q.ask);
const askName = (q) => {
  const t = target(q);
  return q.ask === 0 ? 'the root' : `the ${DEGREE_NAME[q.ask]}${t.label.startsWith('♭') ? ` (${t.label})` : ''}`;
};

// ---------------------------------------------------------------- drawing

function drawChord(host, q, { revealed, showNotes }) {
  host.innerHTML = '';
  const S = 1.7; // drawn larger than the lick staves: one chord, easy to read
  const width = Math.min(host.clientWidth || 300, 300);
  const renderer = new VF.Renderer(host, VF.Renderer.Backends.SVG);
  renderer.resize(width, 104 * S);
  const ctx = renderer.getContext();
  ctx.scale(S, S);
  const stave = new VF.Stave(4, 0, width / S - 8);
  stave.addClef('treble').setContext(ctx).draw();
  if (!showNotes && !revealed) return;
  const keys = q.notes.map((n) => `${n.step.toLowerCase()}${{ '-2': 'bb', '-1': 'b', 0: '', 1: '#', 2: '##' }[n.alter] || ''}/${n.oct}`);
  const sn = new VF.StaveNote({ keys, duration: 'w', auto_stem: true });
  q.notes.forEach((n, k) => {
    const acc = { '-2': 'bb', '-1': 'b', 1: '#', 2: '##' }[n.alter];
    if (acc) sn.addModifier(new VF.Accidental(acc), k);
    if (revealed) sn.setKeyStyle(k, n.degree === q.ask ? { fillStyle: ANSWER_COLOR, strokeStyle: ANSWER_COLOR } : { fillStyle: OTHER_COLOR, strokeStyle: OTHER_COLOR });
  });
  const voice = new VF.Voice({ num_beats: 4, beat_value: 4 }).setMode(VF.Voice.Mode.SOFT).addTickables([sn]);
  new VF.Formatter().joinVoices([voice]).format([voice], width / S - 70);
  voice.draw(ctx, stave);
}

// ---------------------------------------------------------------- the page

let current = null; // { q, revealed, marked }
const score = { right: 0, total: 0, streak: 0 };
let refresh = () => {}; // redraw the tab (set while it is on screen)
let toastFn = () => {};

function sound(q, what, instrument) {
  const chord = q.notes.map((n) => n.midi);
  const t = target(q);
  const steps = {
    chord: [{ midis: chord, at: 0, dur: 2.2 }],
    arpeggio: q.notes.map((n, k) => ({ midis: [n.midi], at: k * 0.45, dur: 0.9 })).concat([{ midis: chord, at: q.notes.length * 0.45 + 0.2, dur: 1.8 }]),
    answer: [{ midis: chord, at: 0, dur: 1.4, vel: 0.6 }, { midis: [t.midi], at: 1.6, dur: 1.6, vel: 0.85 }],
    note: [{ midis: [t.midi], at: 0, dur: 1.6, vel: 0.85 }],
  }[what];
  return playSteps(steps, instrument).catch(() => toastFn('Could not load the sounds. Check your connection.'));
}
function newQuestion() {
  stopSteps();
  current = { q: makeQuestion(prefs(), current && current.q), revealed: false, marked: false, fresh: false };
  return current;
}
function markScore(ok) {
  if (!current || current.marked) return;
  current.marked = true;
  score.total += 1;
  if (ok) { score.right += 1; score.streak += 1; } else score.streak = 0;
}
const scoreInfo = () => ({ right: score.right, total: score.total, streak: score.streak });
function info(withAnswer) {
  const p = prefs();
  const { q } = current;
  const t = target(q);
  const out = {
    settings: { chords: p.qualities, find: p.target, show: p.show, inversions: p.inversions },
    chord: p.show === 'all' || p.show === 'name' || current.revealed ? q.symbol : '(hidden: ear only)',
    find: askName(q),
    revealed: current.revealed,
    score: scoreInfo(),
  };
  if (withAnswer || current.revealed) {
    out.chord = q.symbol;
    out.answer = noteLabel(t);
    out.chord_tones = q.notes.slice().sort((a, b) => a.degree - b.degree).map((n) => `${noteLabel(n)} (${n.label})`).join(', ');
  }
  return out;
}
// A spoken or typed note name → pitch class (C=0). "B flat", "Bb", "B♭", "a sharp", "ef"...
const LETTER_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export function pitchClassOf(text) {
  const t = String(text).trim().replace(/♭/g, 'b').replace(/♯/g, '#');
  const m = t.match(/^([A-Ga-g])\s*(#|b|sharp|flat)?(?![a-z])/i);
  if (!m) return null;
  let pc = LETTER_PC[m[1].toUpperCase()];
  const acc = (m[2] || '').toLowerCase();
  if (acc === '#' || acc === 'sharp') pc += 1;
  else if (acc === 'b' || acc === 'flat') pc -= 1;
  return ((pc % 12) + 12) % 12;
}

/** Ear training for the chat assistant. */
export const earQuiz = {
  start(opts = {}) {
    const patch = {};
    if (opts.chords && opts.chords.length) patch.qualities = QUALITIES.map(([x]) => x).filter((x) => opts.chords.includes(x));
    if (opts.find && TARGETS[opts.find]) patch.target = opts.find;
    if (opts.show && SHOW.some(([v]) => v === opts.show)) patch.show = opts.show;
    if (typeof opts.inversions === 'boolean') patch.inversions = opts.inversions;
    setPrefs(patch);
    if (opts.reset_score) Object.assign(score, { right: 0, total: 0, streak: 0 });
    newQuestion();
    refresh();
    sound(current.q, 'chord', prefs().instrument);
    return info(false);
  },
  status() { if (!current) newQuestion(); return info(false); },
  play(what = 'chord') {
    if (!current) newQuestion();
    if (what === 'note' && !current.revealed) what = 'chord'; // don't give it away
    sound(current.q, what, prefs().instrument);
    return { playing: what };
  },
  reveal() {
    if (!current) newQuestion();
    current.revealed = true;
    refresh();
    sound(current.q, 'answer', prefs().instrument);
    return info(true);
  },
  check(guess) {
    if (!current) newQuestion();
    const pc = pitchClassOf(guess);
    if (pc === null) throw new Error(`"${guess}" isn't a note name. Use a letter A–G with ♭ or ♯.`);
    const t = target(current.q);
    const correct = pc === ((t.midi % 12) + 12) % 12;
    markScore(correct);
    current.revealed = true;
    refresh();
    sound(current.q, 'answer', prefs().instrument);
    return { guess, correct, ...info(true) };
  },
  next() {
    newQuestion();
    refresh();
    sound(current.q, 'chord', prefs().instrument);
    return info(false);
  },
};

/** The Ear tab. `toast` shows a short message. */
export function renderEar(list, { toast = () => {} } = {}) {
  const p = prefs();
  const rerender = () => { list.innerHTML = ''; renderEar(list, { toast }); };
  refresh = () => { if (list.isConnected && document.querySelector('.ear')) rerender(); };
  toastFn = toast;

  // Settings
  const chip = (on, label, onclick) => el('button', { class: `ear-chip${on ? ' on' : ''}`, 'aria-pressed': String(on), onclick }, label);
  const seg = (items, value, key) => el('div', { class: 'seg ear-seg' },
    ...items.map(([v, t]) => el('button', { class: v === value ? 'on' : '', 'aria-pressed': String(v === value), onclick: () => { setPrefs({ [key]: v }); current = null; rerender(); } }, t)));
  const quals = el('div', { class: 'ear-row' }, el('span', { class: 'ear-lbl' }, 'Chords'),
    ...QUALITIES.map(([id, label]) => chip(p.qualities.includes(id), label, () => {
      const next = p.qualities.includes(id) ? p.qualities.filter((x) => x !== id) : [...p.qualities, id];
      if (!next.length) { toast('Pick at least one kind of chord.'); return; }
      setPrefs({ qualities: QUALITIES.map(([x]) => x).filter((x) => next.includes(x)) });
      current = null;
      rerender();
    })),
    chip(p.qualities.length === 3, 'All', () => { setPrefs({ qualities: ['m7', '7', 'maj7'] }); current = null; rerender(); }));
  const targets = el('div', { class: 'ear-row' }, el('span', { class: 'ear-lbl' }, 'Find'), seg(Object.entries(TARGETS).map(([k, t]) => [k, t.label]), p.target, 'target'));
  const show = el('div', { class: 'ear-row' }, el('span', { class: 'ear-lbl' }, 'Show'), seg(SHOW, p.show, 'show'));
  const check = (key, label) => el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: p[key], onchange: (e) => { setPrefs({ [key]: e.target.checked }); if (key === 'inversions') current = null; rerender(); } }), label);
  const extras = el('div', { class: 'ear-row' },
    el('span', { class: 'ear-lbl' }, 'Sound'),
    el('div', { class: 'seg ear-seg' }, ...[['piano', 'Piano'], ['guitar', 'Guitar']].map(([v, t]) => el('button', { class: v === p.instrument ? 'on' : '', onclick: () => { setPrefs({ instrument: v }); rerender(); } }, t))),
    check('inversions', 'Inversions'),
    check('auto', 'Play each new chord'));

  // The question
  if (!current) current = { q: makeQuestion(p), revealed: false, marked: false, fresh: true };
  const { q } = current;
  const t = target(q);
  const showName = p.show === 'all' || p.show === 'name' || current.revealed;
  const showNotes = p.show === 'all' || p.show === 'notes';
  const staff = el('div', { class: 'ear-staff' });
  const chordMidis = q.notes.map((n) => n.midi);
  const playChord = () => sound(q, 'chord', p.instrument);
  const playArp = () => sound(q, 'arpeggio', p.instrument);
  const playAnswer = () => sound(q, 'answer', p.instrument);
  const playTarget = () => sound(q, 'note', p.instrument);

  const reveal = () => {
    if (current.revealed) { playAnswer(); return; }
    current.revealed = true;
    rerender();
    playAnswer();
  };
  const next = () => {
    stopSteps();
    current = { q: makeQuestion(p, q), revealed: false, marked: false, fresh: true };
    rerender();
  };
  const mark = (ok) => { markScore(ok); next(); };

  const answerBox = current.revealed
    ? el('div', { class: 'ear-answer' },
      el('p', {}, el('b', {}, `${askName(q)[0].toUpperCase()}${askName(q).slice(1)} of ${q.symbol} is `), el('b', { class: 'ear-note' }, noteLabel(t)), '.'),
      el('p', { class: 'muted' }, `${q.symbol}: ${q.notes.slice().sort((a, b) => a.degree - b.degree).map((n) => `${noteLabel(n)} (${n.label})`).join(' · ')}${q.inv ? ` — ${['root position', '1st inversion', '2nd inversion', '3rd inversion'][q.inv]}` : ''}`),
      el('div', { class: 'ear-mark' },
        el('span', {}, 'Did you get it?'),
        el('button', { class: 'btn primary', onclick: () => mark(true) }, '✓ Got it'),
        el('button', { class: 'btn ghost', onclick: () => mark(false) }, '✗ Missed'),
        el('button', { class: 'linkish', onclick: () => next() }, 'Skip')))
    : null;

  const card = el('section', { class: 'ear-card' },
    el('div', { class: 'ear-q' },
      el('div', { class: 'ear-symbol' }, showName ? q.symbol : '?'),
      el('div', { class: 'ear-ask' }, 'Find ', el('b', {}, askName(q)))),
    staff,
    el('div', { class: 'ear-buttons' },
      el('button', { class: 'btn ghost', onclick: playChord }, '▶ Chord'),
      el('button', { class: 'btn ghost', onclick: playArp }, '▶ Arpeggio'),
      current.revealed ? el('button', { class: 'btn ghost', onclick: playTarget }, `▶ ${noteLabel(t)} alone`) : null,
      current.revealed
        ? el('button', { class: 'btn primary', onclick: next }, 'Next →')
        : el('button', { class: 'btn primary ear-reveal', onclick: reveal }, 'Answer')),
    answerBox,
    el('p', { class: 'ear-score muted' },
      score.total ? `${score.right} / ${score.total} right (${Math.round((100 * score.right) / score.total)}%)${score.streak > 1 ? ` · ${score.streak} in a row` : ''}` : 'Sing or play the note, then press Answer to check.',
      score.total ? el('button', { class: 'linkish', onclick: () => { Object.assign(score, { right: 0, total: 0, streak: 0 }); rerender(); } }, 'Reset') : null));

  list.append(el('div', { class: 'ear' },
    el('header', { class: 'ear-head' }, el('h2', {}, 'Ear training'),
      el('p', { class: 'muted' }, 'Hear a chord and find the note asked for: the 3rd, the 7th (the guide tones) or any chord tone. Press Answer to see it coloured and hear it on its own.')),
    card,
    el('div', { class: 'ear-settings' }, quals, targets, show, extras)));

  requestAnimationFrame(() => {
    try { drawChord(staff, q, { revealed: current.revealed, showNotes }); } catch (e) { console.error(e); }
  });
  if (current.fresh) {
    current.fresh = false;
    if (p.auto && playedOnce) playChord();
    playedOnce = true;
  }
  keys = { next, reveal, playChord };
  if (!keysBound) {
    keysBound = true;
    // Keyboard: Enter or space = Answer, then Next; C = the chord again.
    document.addEventListener('keydown', (e) => {
      if (!document.querySelector('.ear') || !keys || e.target.closest('input, textarea, select, button')) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); (current && current.revealed ? keys.next : keys.reveal)(); }
      else if (e.key === 'c' || e.key === 'C') keys.playChord();
    });
  }
}
let playedOnce = false; // the very first chord waits for a tap (phones need one)
let keysBound = false;
let keys = null;
