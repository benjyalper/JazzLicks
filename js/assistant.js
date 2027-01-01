// The chat assistant: talk (or type) to Claude about your licks. It can list,
// read, analyse, create, change, transpose, open and play licks through the
// tools below, which run here in the page. Claude is called straight from the
// browser with the user's own Anthropic API key, kept on this device only
// (never synced). The SDK is loaded the first time the chat is used.
import { earQuiz } from './ear.js';
import { MEASURE_TICKS, KEY_SIGS, noteTicks, midi, chordText, transposeMeasures } from './music.js';
import { lineFacts, ROLES, noteName } from './analyse.js';
import { LESSONS, exampleFor, generatedMeasures, inKeyText } from './study.js';

const MODEL = 'claude-opus-5-6';
const KEY_STORE = 'jazzlicks.claudeKey';
const PREFS_STORE = 'jazzlicks.chatPrefs';
const MAX_BARS = 8;

let app = null; // functions from app.js
let Anthropic = null;
let client = null;
let messages = []; // the conversation, exactly as sent and received (append-only)
let busy = false;
let stream = null;
let panel = null;

// ---------------------------------------------------------------- notation

// The text form of music the assistant reads and writes:
//   bars split by "|", each bar "Chord [Chord] : notes"
//   a note is pitch+octave with an optional /length: C5 Bb4/q F#4/8. r/h
//   lengths 16 8 q h w (8 is the default); "." dotted, "t" triplet, "~" tied to the next note.
const LEN = new Set(['16', '8', 'q', 'h', 'w']);
const CHORD_RE = /^([A-G])(b|#|♭|♯)?(maj7|Δ7?|M7|m7b5|m7♭5|ø7?|-7|m7|min7|7)$/;

function parseChord(s) {
  const m = s.trim().match(CHORD_RE);
  if (!m) throw new Error(`"${s}" is not a chord this app knows. Use maj7, m7, 7 or m7b5 (e.g. Bbmaj7, Dm7, G7, Em7b5).`);
  const acc = { b: 'b', '♭': 'b', '#': '#', '♯': '#' }[m[2]] || '';
  const q = m[3];
  const quality = /^(maj7|Δ|Δ7|M7)$/.test(q) ? 'maj7' : /^(m7b5|m7♭5|ø|ø7)$/.test(q) ? 'm7b5' : /^(m7|-7|min7)$/.test(q) ? 'm7' : '7';
  return { root: m[1] + acc, quality };
}

function parseNote(tok) {
  const m = tok.match(/^(r|[A-G](?:bb|##|b|#|♭|♯)?\d)(?:\/(16|8|q|h|w))?(\.)?(t)?(~)?$/);
  if (!m) throw new Error(`"${tok}" is not a note. Write e.g. C5, Bb4/q, F#4/8., r/q (lengths 16 8 q h w; "." dotted, "t" triplet, "~" tie).`);
  const dur = m[2] || '8';
  const base = { dur, dots: m[3] ? 1 : 0, tie: !!m[5], ...(m[4] ? { trip: true } : {}) };
  if (m[4] && m[3]) throw new Error(`"${tok}": a note can't be both dotted and a triplet.`);
  if (m[4] && !['16', '8', 'q'].includes(dur)) throw new Error(`"${tok}": triplets can be 16ths, 8ths or quarters.`);
  if (m[1] === 'r') return { rest: true, ...base, tie: false };
  const p = m[1].match(/^([A-G])(bb|##|b|#|♭|♯)?(\d)$/);
  const alter = { bb: -2, '##': 2, b: -1, '♭': -1, '#': 1, '♯': 1 }[p[2]] || 0;
  const oct = Number(p[3]);
  if (oct < 2 || oct > 7) throw new Error(`"${tok}" is out of range (use octaves 3–6; middle C is C4).`);
  return { rest: false, step: p[1], alter, oct, ...base };
}

// Fill the rest of a bar with rests, written the way they're read.
function padBar(notes, used) {
  let t = used;
  while (t < MEASURE_TICKS) {
    const left = MEASURE_TICKS - t;
    const dur = t % 24 === 0 && left >= 24 ? 'q' : left >= 12 && t % 12 === 0 ? '8' : '16';
    notes.push({ rest: true, dur, dots: 0, tie: false });
    t += { q: 24, 8: 12, 16: 6 }[dur];
  }
}

/** [{chords: "Dm7 G7", notes: "D5 F5 A5/q r/h"}] → measures (throws a clear error). */
function parseBars(bars) {
  if (!Array.isArray(bars) || !bars.length) throw new Error('Give at least one bar.');
  if (bars.length > MAX_BARS) throw new Error(`A lick has at most ${MAX_BARS} bars.`);
  return bars.map((b, k) => {
    const cs = String(b.chords || '').split(/\s+/).filter((c) => c && c !== '-' && c !== '%');
    if (cs.length > 2) throw new Error(`Bar ${k + 1}: at most 2 chords per bar (beat 1 and beat 3).`);
    const chords = [cs[0] ? parseChord(cs[0]) : null, cs[1] ? parseChord(cs[1]) : null];
    const notes = [];
    let t = 0;
    for (const tok of String(b.notes || '').split(/\s+/).filter(Boolean)) {
      let n;
      try { n = parseNote(tok); } catch (e) { throw new Error(`Bar ${k + 1}: ${e.message}`); }
      notes.push(n);
      t += noteTicks(n);
    }
    if (t > MEASURE_TICKS + 0.01) throw new Error(`Bar ${k + 1} has ${t / 24} beats; a bar of 4/4 holds 4.`);
    const trip = notes.filter((n) => n.trip).reduce((s, n) => s + noteTicks(n), 0);
    if (Math.abs(trip % 24) > 0.01 && Math.abs((trip % 24) - 24) > 0.01) throw new Error(`Bar ${k + 1}: triplets must come in complete groups (three triplet 8ths = one beat).`);
    if (notes.length) padBar(notes, Math.round(t)); // a bar with no notes stays empty (Minus 1 tracks)
    return { chords, notes };
  });
}

const chordStr = (c) => (c ? `${c.root}${c.quality}` : '');
function noteStr(n) {
  const len = n.dur === '8' ? '' : `/${n.dur}`;
  const mods = `${n.dots ? '.' : ''}${n.trip ? 't' : ''}${n.tie ? '~' : ''}`;
  if (n.rest) return `r${len || (mods ? '/8' : '')}${n.dots ? '.' : ''}${n.trip ? 't' : ''}`;
  const acc = { '-2': 'bb', '-1': 'b', 1: '#', 2: '##' }[n.alter] || '';
  return `${n.step}${acc}${n.oct}${len}${mods}`;
}

/** A lick in the text form, plus what every note does over its chord. */
function describe(p, withAnalysis = true) {
  const bars = p.measures.map((m) => ({ chords: m.chords.map(chordStr).filter(Boolean).join(' ') || '-', notes: m.notes.map(noteStr).join(' ') }));
  const out = {
    id: p.id, title: p.title || '(untitled)', tab: app.categoryOf(p), group: p.group || null,
    key: p.keySig, tempo: p.tempo, style: p.style || 'swing', instrument: p.instrument,
    words: p.text || '', bars,
  };
  if (!withAnalysis) return out;
  let facts;
  try { facts = lineFacts(p); } catch (e) { return out; }
  if (!facts.notes.length) return out;
  out.notes = facts.notes.map((x) => ({
    bar: Math.floor(x.tick / MEASURE_TICKS) + 1,
    beat: Math.round(((x.tick % MEASURE_TICKS) / 24 + 1) * 100) / 100,
    note: `${noteName(x.n)}${x.n.oct}`,
    chord: x.chord ? chordText(x.chord) : null,
    degree: x.degree,
    role: x.role ? ROLES[x.role].label : null,
  }));
  const s = facts.stats;
  out.scorecard = {
    notes: s.notes,
    chord_tones_on_beats_pct: s.beatPct,
    chromatic_approaches: s.approaches,
    enclosures: s.enclosures,
    changes_reached_by_3rd_or_7th: `${s.guide.ok} of ${s.guide.total}`,
    anticipations: s.anticipations,
    phrases_starting_off_the_beat: `${s.offStarts} of ${s.starts}`,
  };
  return out;
}

// ---------------------------------------------------------------- tools

const KEYS = KEY_SIGS.map((k) => k.key);
const TABS = ['licks', 'scales', 'minus1', 'cats'];
const BAR_SCHEMA = {
  type: 'object',
  properties: {
    chords: { type: 'string', description: 'Chords for this bar: one (whole bar) or two (beat 1 and beat 3), e.g. "Dm7 G7" or "Cmaj7". Qualities: maj7, m7, 7, m7b5. "-" for none.' },
    notes: { type: 'string', description: 'The notes, space separated, e.g. "r D5 F5 A5 C6/q B5 A5". Must not exceed 4 beats; a shorter bar is filled with rests.' },
  },
  required: ['chords', 'notes'],
};
const GEN_SCHEMA = {
  type: 'object',
  description: 'Generator settings (all optional).',
  properties: {
    shape: { type: 'string', enum: ['arpUp', 'scaleUp', 'mixed'], description: 'arpUp = arpeggio up, scale down; scaleUp = scale up, arpeggio down' },
    turnMin: { type: 'integer', description: 'Change direction after at least this many notes (2–8)' },
    turnMax: { type: 'integer', description: '… and at most this many' },
    chrom: { type: 'string', enum: ['low', 'med', 'high'], description: 'How many chromatic passing notes' },
    into: { type: 'string', enum: ['approach', 'enclosure', 'mix', 'plain'], description: 'How to go into each chord change' },
    breaks: { type: 'boolean' }, breakLevel: { type: 'integer', description: '1–4: how many/long the rests between phrases are' },
    dooDat: { type: 'boolean', description: 'End phrases with a doo-dat' },
    leaps: { type: 'boolean' }, rhythm: { type: 'boolean', description: 'Triplet turns and anticipations' },
    durations: { type: 'boolean', description: 'Mix note lengths (off = all 8ths)' },
    durMin: { type: 'string', enum: ['16', '8', 'q', 'qd', 'h'] }, durMax: { type: 'string', enum: ['16', '8', 'q', 'qd', 'h'] },
  },
};

const TOOLS = [
  {
    name: 'list_items',
    description: 'List the user\'s licks, scales, Minus 1 tracks and Cats lines, in the order the app shows them (number = position in its tab, so "example 3" in a tab is number 3). Use it to find an item before reading or changing it.',
    input_schema: {
      type: 'object',
      properties: {
        tab: { type: 'string', enum: TABS, description: 'Only this tab' },
        query: { type: 'string', description: 'Only items whose title, group or words contain this' },
      },
    },
  },
  {
    name: 'get_item',
    description: 'Read one item in full: chords and notes bar by bar (in the notation), and an analysis of every note (degree over its chord and its role: chord tone on the beat, approach, enclosure, passing note, tension) with a scorecard.',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'create_item',
    description: 'Create a new lick (or scale, Minus 1 track or Cats line) from chords and notes you write. Check the line first: bars of exactly 4 beats, notes spelled correctly for the key and chord, chord tones on strong beats unless you mean otherwise. A Minus 1 track has chords and no notes (notes "").',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        tab: { type: 'string', enum: TABS, description: 'Default licks' },
        group: { type: 'string', description: 'Optional group path, levels joined by " › ", e.g. "Minor ii–V–i"' },
        key: { type: 'string', enum: KEYS, description: 'Key signature (major key name; use the relative major for minor, e.g. Bb for G minor)' },
        tempo: { type: 'integer', description: 'bpm, default 160' },
        style: { type: 'string', enum: ['swing', 'latin'], description: 'swing, or latin (the app calls it Bossa)' },
        words: { type: 'string', description: 'A short note about the lick shown under it' },
        bars: { type: 'array', items: BAR_SCHEMA, description: `1–${MAX_BARS} bars` },
      },
      required: ['title', 'key', 'bars'],
    },
  },
  {
    name: 'generate_line',
    description: 'Create a new lick with the app\'s bebop line generator: give the chords and a starting note and it writes an idiomatic line through all the changes (looping back to bar 1). Good for quick ideas; use create_item to write a line yourself.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        tab: { type: 'string', enum: TABS },
        group: { type: 'string' },
        key: { type: 'string', enum: KEYS },
        chords: { type: 'string', description: 'Bars split by "|", e.g. "Em7b5 | A7 | Dm7 | Dm7" (up to 8 bars, up to 2 chords per bar)' },
        start: { type: 'string', description: 'First note, a chord tone of the first chord, e.g. "G4"' },
        settings: GEN_SCHEMA,
        seed: { type: 'integer', description: 'Different seeds give different lines' },
      },
      required: ['title', 'key', 'chords', 'start'],
    },
  },
  {
    name: 'update_item',
    description: 'Change an existing item: title, group, words, tempo, style, or its music (bars replaces all chords and notes). To transpose, give key: the notes and chords move to the new key. Only change what the user asked for. The user can undo with the app\'s Undo.',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        title: { type: 'string' }, group: { type: 'string' }, words: { type: 'string' },
        tempo: { type: 'integer' }, style: { type: 'string', enum: ['swing', 'latin'], description: 'swing, or latin (the app calls it Bossa)' },
        key: { type: 'string', enum: KEYS, description: 'Transpose to this key' },
        practice: { type: 'string', enum: ['off', 'keys', 'speed'], description: 'off = normal, keys = round all 12 keys, speed = +4 bpm each time' },
        minus1: { type: 'boolean', description: 'Band without the melody' },
        loop: { type: 'boolean' },
        bars: { type: 'array', items: BAR_SCHEMA },
      },
      required: ['id'],
    },
  },
  {
    name: 'show_item',
    description: 'Show an item on screen (switch to its tab and scroll to it), optionally open it for editing, and optionally play it.',
    input_schema: {
      type: 'object',
      properties: { id: { type: 'string' }, edit: { type: 'boolean' }, play: { type: 'boolean' } },
      required: ['id'],
    },
  },
  {
    name: 'stop_playing',
    description: 'Stop playback.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'ear_quiz',
    description: 'Run the Ear tab\'s ear-training quiz: a random m7, 7 or maj7 chord is played (and shown) and the user finds one of its notes. action "start" opens the Ear tab with the given settings and plays the first chord; "next" plays a new chord; "play" replays (what: chord | arpeggio | answer | note); "check" takes the user\'s guess (a note name) and says if it was right, reveals and plays the answer and keeps score; "reveal" shows and plays the answer without scoring; "status" tells the current question and score. Results never include the answer until it is revealed or checked, so do not guess it yourself.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'next', 'play', 'check', 'reveal', 'status'] },
        chords: { type: 'array', items: { type: 'string', enum: ['m7', '7', 'maj7'] }, description: 'start: kinds of chord (all three = random functions)' },
        find: { type: 'string', enum: ['third', 'seventh', 'guide', 'tones'], description: 'start: 3rds, 7ths, guide tones (3rd or 7th) or chord tones (1 3 5 7)' },
        show: { type: 'string', enum: ['all', 'notes', 'name', 'none'], description: 'start: show chord name and notes, notes only, name only, or nothing (ear only)' },
        inversions: { type: 'boolean' },
        reset_score: { type: 'boolean' },
        what: { type: 'string', enum: ['chord', 'arpeggio', 'answer', 'note'] },
        guess: { type: 'string', description: 'check: the note the user named, e.g. "B♭"' },
      },
      required: ['action'],
    },
  },
  {
    name: 'play_lesson',
    description: 'Open a Study lesson on screen and play its example line (part "example", the default), or the user\'s own exercise for that lesson (part "exercise"). Use this whenever the user asks to hear or play a lesson\'s example; no need to copy it into Licks.',
    input_schema: { type: 'object', properties: { id: { type: 'string', description: 'Lesson id, e.g. "3.2"' }, part: { type: 'string', enum: ['example', 'exercise'] } }, required: ['id'] },
  },
  {
    name: 'get_lesson',
    description: 'Read a Study lesson (ids 1.1 … 10.3): its text, example line with analysis, checks and practice steps, in the user\'s study key. Without id, lists all lessons.',
    input_schema: { type: 'object', properties: { id: { type: 'string' }, show: { type: 'boolean', description: 'Also open it on screen' } } },
  },
].map((t) => ({ ...t, eager_input_streaming: true }));

// Inputs stream in as they are written, so check them against the schema here.
function validate(schema, v, path = 'input') {
  if (schema.type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return `${path} must be an object`;
    for (const r of schema.required || []) if (v[r] === undefined) return `${path}.${r} is required`;
    for (const [k, s] of Object.entries(schema.properties || {})) {
      if (v[k] === undefined) continue;
      const e = validate(s, v[k], `${path}.${k}`);
      if (e) return e;
    }
    return null;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(v)) return `${path} must be a list`;
    for (let i = 0; i < v.length; i++) { const e = validate(schema.items, v[i], `${path}[${i}]`); if (e) return e; }
    return null;
  }
  if (schema.type === 'string' && typeof v !== 'string') return `${path} must be text`;
  if (schema.type === 'integer' && !Number.isInteger(v)) return `${path} must be a whole number`;
  if (schema.type === 'boolean' && typeof v !== 'boolean') return `${path} must be true or false`;
  if (schema.enum && !schema.enum.includes(v)) return `${path} must be one of ${schema.enum.join(', ')}`;
  return null;
}

function itemsIn(tab) {
  return app.ordered(tab);
}
function mustGet(id) {
  const p = app.byId(id);
  if (!p) throw new Error(`No item with id "${id}". Use list_items to find it.`);
  return p;
}
const clampTempo = (t) => Math.max(40, Math.min(360, t));

const RUN = {
  list_items({ tab, query }) {
    const q = (query || '').toLowerCase();
    const tabs = tab ? [tab] : TABS;
    return tabs.flatMap((t) => itemsIn(t).map((p, k) => ({ p, n: k + 1, t })))
      .filter(({ p }) => !q || [p.title, p.group, p.text].join(' ').toLowerCase().includes(q))
      .map(({ p, n, t }) => ({
        n, tab: t, id: p.id, title: p.title || '(untitled)', group: p.group || null, key: p.keySig, bars: p.measures.length,
        chords: p.measures.map((m) => m.chords.map(chordStr).filter(Boolean).join(' ') || '-').join(' | '),
      }));
  },
  get_item({ id }) { return describe(mustGet(id)); },
  create_item(a) {
    const p = app.newPhrase(a.tab || 'licks');
    Object.assign(p, {
      title: a.title, keySig: a.key, measures: parseBars(a.bars),
      ...(a.group ? { group: a.group } : {}), ...(a.words ? { text: a.words } : {}),
      ...(a.tempo ? { tempo: clampTempo(a.tempo) } : {}), ...(a.style ? { style: a.style } : {}),
    });
    app.add(p);
    return { created: describe(p) };
  },
  generate_line(a) {
    const spec = a.chords.split('|').map((b) => b.trim()).filter(Boolean);
    if (!spec.length || spec.length > MAX_BARS) throw new Error(`Give 1–${MAX_BARS} bars of chords.`);
    // Normalise the chords so the generator reads them.
    const chords = spec.map((b, k) => {
      const cs = b.split(/\s+/).filter((c) => c && c !== '-');
      if (!cs.length && k === 0) throw new Error('The first bar needs a chord.');
      return cs.map((c) => chordStr(parseChord(c))).join(' ') || '-';
    }).join(' | ');
    const start = parseNote(a.start);
    if (start.rest) throw new Error('Start on a note, not a rest.');
    const p = app.newPhrase(a.tab || 'licks');
    const measures = generatedMeasures({ chords, key: a.key, start: a.start.replace(/[\/].*$/, '').replace('♭', 'b').replace('♯', '#'), gen: a.settings || {}, seed: a.seed || Math.floor(Math.random() * 1000) + 1 });
    Object.assign(p, { title: a.title, keySig: a.key, measures, analyse: true, ...(a.group ? { group: a.group } : {}) });
    app.add(p);
    return { created: describe(p) };
  },
  update_item(a) {
    const p = mustGet(a.id);
    app.snapshot(p);
    const measures = a.bars ? parseBars(a.bars) : null; // parse first: nothing changes on an error
    if (measures) p.measures = measures;
    if (a.key && a.key !== p.keySig) { p.measures = transposeMeasures(p.measures, p.keySig, a.key); p.keySig = a.key; }
    if (a.title !== undefined) p.title = a.title;
    if (a.group !== undefined) { if (a.group) p.group = a.group; else delete p.group; }
    if (a.words !== undefined) p.text = a.words;
    if (a.tempo) p.tempo = clampTempo(a.tempo);
    if (a.style) p.style = a.style;
    if (a.practice) p.practice = a.practice;
    if (a.minus1 !== undefined) p.melody = !a.minus1;
    if (a.loop !== undefined) p.loop = a.loop;
    app.changed(p);
    return { updated: describe(p) };
  },
  show_item({ id, edit, play }) {
    const p = mustGet(id);
    app.show(p.id, !!edit);
    if (play) app.play(p.id);
    return { shown: p.title, playing: !!play };
  },
  stop_playing() { app.stop(); return { stopped: true }; },
  ear_quiz({ action, chords, find, show, inversions, reset_score: resetScore, what, guess }) {
    app.openTab('ear');
    if (action === 'start') return earQuiz.start({ chords, find, show, inversions, reset_score: resetScore });
    if (action === 'next') return earQuiz.next();
    if (action === 'play') return earQuiz.play(what);
    if (action === 'reveal') return earQuiz.reveal();
    if (action === 'check') { if (!guess) throw new Error('check needs the guess.'); return earQuiz.check(guess); }
    return earQuiz.status();
  },
  async play_lesson({ id, part = 'example' }) {
    const l = LESSONS.find((x) => x.id === id);
    if (!l) throw new Error(`No lesson ${id}. Lessons go from 1.1 to 10.3.`);
    const r = await app.playLesson(l.id, part);
    if (r === 'none') return { lesson: l.id, playing: false, note: 'The user has not written an exercise for this lesson yet; the lesson is open on screen.' };
    if (r !== 'playing') throw new Error('Could not find the play button on the lesson page.');
    return { lesson: l.id, title: l.title, part, playing: true };
  },
  get_lesson({ id, show }) {
    const key = app.studyKey();
    if (!id) return LESSONS.map((l) => ({ id: l.id, title: l.title, unit: l.unit.title, done: app.lessonDone(l.id) }));
    const l = LESSONS.find((x) => x.id === id);
    if (!l) throw new Error(`No lesson ${id}. Lessons go from 1.1 to 10.3.`);
    const own = !key || key === 'own';
    const T = (t) => inKeyText(t, l.keySig, own ? l.keySig : key);
    let ex = exampleFor(l);
    if (!own && key !== ex.keySig) ex = { ...ex, measures: transposeMeasures(ex.measures, ex.keySig, key), keySig: key };
    if (show) app.showLesson(l.id);
    return {
      id: l.id, title: l.title, unit: l.unit.title, key: own ? l.keySig : key, goal: T(l.goal), text: l.text.map(T),
      listen_for: T(l.listen), practice: l.practice.map(T), done: app.lessonDone(l.id),
      example: describe({ ...ex, id: `example-${l.id}`, title: 'Example' }),
    };
  },
};

// What the user is looking at, sent with each message so "this lick" and
// "example 3" make sense.
function viewNote() {
  const v = app.view();
  const lines = [`Tab: ${v.tab}${v.group ? `, group "${v.group}"` : ''}${v.search ? `, search "${v.search}"` : ''}.`];
  if (v.tab === 'ear') { const e = earQuiz.status(); lines.push(`Ear quiz on screen: chord ${e.chord}, find ${e.find}${e.revealed ? `, answer shown (${e.answer})` : ''}; score ${e.score.right}/${e.score.total}.`); }
  if (v.tab === 'study') lines.push(`Study: open lesson ${v.lesson}; study key ${v.studyKey === 'own' ? "each lesson's own key" : v.studyKey}.`);
  if (v.editing) lines.push(`Open for editing: "${v.editing.title}" (id ${v.editing.id})${v.sel ? `, note selected in bar ${v.sel.m + 1}` : ''}.`);
  if (v.playing) lines.push(`Playing: "${v.playing.title}" (id ${v.playing.id}).`);
  if (v.items.length) lines.push(`Shown in this tab, in order: ${v.items.slice(0, 30).map((p, k) => `${k + 1}. "${p.title}" (id ${p.id})`).join('; ')}${v.items.length > 30 ? ` … and ${v.items.length - 30} more` : ''}.`);
  return `<app_view>\n${lines.join('\n')}\n</app_view>`;
}

const SYSTEM = `You are the assistant inside JazzLicks, a web app where a jazz student writes and practises short bebop phrases ("licks") on a treble staff with chord symbols, played back with piano or guitar, bass and drums, in swing or bossa. The app has tabs: Licks, Scales, Minus 1 (backing tracks: chords, no notes), Cats (lines learned from records), Study (a 24-lesson bebop course) and Theory.

You help the user talk about, analyse, write and practise jazz lines, and you work on their data with the tools. Use the tools whenever the question is about their items, lessons or the screen; never guess what a lick contains. When the user says "this", "it", "example 3" or similar, the <app_view> note sent with their message says what is on screen and the order of items, so you can resolve it (list_items gives the same order).

Music in the tools uses this notation. Bars are separate entries with "chords" and "notes". Chords: root + maj7, m7, 7 or m7b5, e.g. Bbmaj7, Dm7, G7, Em7b5; one per bar, or two (beat 1 and beat 3). These four qualities are all the app can show; for altered dominants write 7 and use the altered notes in the line. Notes: pitch + octave (middle C = C4; a good range for lines is A3 to C6), e.g. D5, Bb4, F#5, then an optional length: /16 /8 /q /h /w (8th is the default), "." for dotted (C5/q.), "t" for triplet (three C5t D5t E5t = one beat), "~" to tie into the next note of the same pitch. Rests: r, r/q, r/h. Every bar is 4/4: count carefully so each bar holds exactly 4 beats. Spell notes correctly for the chord and key (Gm7: Bb not A#; D7: F# not Gb). Key is the key signature as a major key; for minor use the relative major (D minor → F, C minor → Eb). For a minor ii–V–i in D: Em7b5 | A7 | Dm7 | Dm7 with key F.

Write lines the way bebop players do: chord tones on strong beats, scale steps and chromatic passing notes in between (chromatics off the beat), approach notes and enclosures into the 3rd or 7th of the next chord, guide tones connecting the changes, a mix of arpeggio and scale motion that changes direction every few notes, phrases that start on an "and" and end with space. Before you create a line, check it yourself; after creating it, the tool returns the analysis, so look at it and fix anything that went wrong.

When asked to analyse, read the item, then explain in plain words: degrees over each chord, which notes are targets, approaches, enclosures or tensions, how the line moves into each change, and one or two concrete suggestions. Name notes with ♭ and ♯ in your replies.

Replies may be read aloud, so keep them short and conversational: a few sentences, or a short list when listing degrees. No tables, no code blocks, no notation strings unless the user asks for them. After creating or changing something, say in one line what you made and where it is (tab and group), and offer to show or play it. For ear training, use ear_quiz: start it with the settings the user asks for ("quiz me on the 3rds of minor chords" → chords [m7], find third), then give the question in a few words ("Here's the chord: find the 3rd.") without naming the answer. When the user names a note, call check with it and say right or wrong and what it was, then go on with next unless they want to stop. "Again" or "play it again" → play. Keep quiz replies very short, one sentence. To play a lesson's example (or the user's exercise for a lesson), use play_lesson; "the example" while a lesson is open means that lesson's example. Do not delete anything; if asked, say they can delete it from the item's ⋯ menu. Reply in the language the user writes in.`;

// ---------------------------------------------------------------- the conversation

function prefs() {
  try { return { speak: false, lang: 'auto', ...(JSON.parse(localStorage.getItem(PREFS_STORE)) || {}) }; } catch (e) { return { speak: false, lang: 'auto' }; }
}
function setPrefs(patch) {
  try { localStorage.setItem(PREFS_STORE, JSON.stringify({ ...prefs(), ...patch })); } catch (e) { /* ignore */ }
}
function apiKey() {
  try { return localStorage.getItem(KEY_STORE) || ''; } catch (e) { return ''; }
}

async function getClient() {
  if (!Anthropic) Anthropic = (await import('../lib/anthropic-sdk.js')).default;
  const key = apiKey();
  if (!client || client.apiKey !== key) client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
  return client;
}

function errorText(err) {
  if (!Anthropic) return err.message || String(err);
  if (err instanceof Anthropic.AuthenticationError) return 'Your API key was refused. Check it in ⚙ Settings.';
  if (err instanceof Anthropic.PermissionDeniedError) return 'This API key isn\'t allowed to use this model.';
  if (err instanceof Anthropic.RateLimitError) return 'Too many requests just now. Wait a moment and try again.';
  if (err instanceof Anthropic.BadRequestError) return `The request was refused: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return 'Couldn\'t reach Claude. Check your connection.';
  if (err instanceof Anthropic.APIError) return `Claude error ${err.status ?? ''}: ${err.message}`;
  return err.message || String(err);
}

// iPhone only lets a page start speaking right after a tap. Saying nothing,
// silently, inside each tap unlocks speech for the reply that comes later.
let unlocked = false;
function unlockSpeech() {
  if (studioVoice()) unlockAudio();
  const ss = window.speechSynthesis;
  if (!ss || ss.speaking || ss.pending) return;
  try {
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    ss.speak(u);
    unlocked = true;
  } catch (e) { /* ignore */ }
}
let askedByVoice = false; // the last message was spoken with 🎤: answer aloud

async function send(text) {
  if (busy || !text.trim()) return;
  if (!apiKey()) { openSettings(true); return; }
  busy = true;
  setBusy(true);
  addBubble('user', text);
  messages.push({ role: 'user', content: [{ type: 'text', text }, { type: 'text', text: viewNote() }] });
  let spoken = '';
  try {
    const c = await getClient();
    let retries = 0;
    for (let turn = 0; turn < 12; turn++) {
      const bubble = addBubble('assistant', '');
      bubble.classList.add('thinking');
      let shown = '';
      stream = c.beta.messages.stream({
        model: MODEL,
        max_tokens: 32000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'medium' },
        cache_control: { type: 'ephemeral' },
        system: SYSTEM,
        tools: TOOLS,
        messages,
      });
      stream.on('text', (d) => {
        bubble.classList.remove('thinking');
        shown += d;
        setBubbleText(bubble, shown);
      });
      let msg;
      try {
        msg = await stream.finalMessage();
        retries = 0;
      } catch (err) {
        bubble.remove();
        if (stream.aborted || (err && err.name === 'APIUserAbortError')) throw Object.assign(new Error('Stopped.'), { quiet: true });
        // A tool input that couldn't be parsed, or a dropped connection: try the turn again.
        if ((Anthropic && err instanceof Anthropic.APIError) || retries++ >= 2) throw err;
        turn--;
        continue;
      }
      bubble.classList.remove('thinking');
      if (!shown) bubble.remove();
      spoken += shown ? `${shown} ` : '';

      if (msg.stop_reason === 'refusal') {
        messages.push({ role: 'assistant', content: msg.content });
        addBubble('note', 'Claude declined to answer that.');
        break;
      }
      const uses = msg.content.filter((b) => b.type === 'tool_use');
      if (msg.stop_reason !== 'tool_use' || !uses.length) {
        messages.push({ role: 'assistant', content: msg.content });
        if (msg.stop_reason === 'max_tokens') addBubble('note', 'The reply was cut off (too long).');
        break;
      }
      messages.push({ role: 'assistant', content: msg.content });
      const results = [];
      for (const u of uses) results.push(await (async () => {
        const tool = TOOLS.find((t) => t.name === u.name);
        try {
          if (!tool) throw new Error(`Unknown tool ${u.name}`);
          const bad = validate(tool.input_schema, u.input);
          if (bad) throw new Error(`Invalid input: ${bad}`);
          const out = await RUN[u.name](u.input);
          actionChip(u.name, u.input, out);
          return { type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out) };
        } catch (e) {
          return { type: 'tool_result', tool_use_id: u.id, content: e.message || String(e), is_error: true };
        }
      })());
      messages.push({ role: 'user', content: results }); // all results of a turn in one message
    }
  } catch (err) {
    if (!err.quiet) addBubble('note', errorText(err));
    else addBubble('note', 'Stopped.');
    // Keep the history valid: drop an unanswered user turn so the next message starts clean.
    trimDangling();
  } finally {
    stream = null;
    busy = false;
    setBusy(false);
    afterReply(spoken);
  }
}

// After an error the last entry may be a user turn with no reply: remove it
// (and a dangling tool call) so the conversation can go on.
function trimDangling() {
  while (messages.length && messages[messages.length - 1].role === 'user') {
    messages.pop();
    const last = messages[messages.length - 1];
    if (last && last.role === 'assistant' && last.content.some((b) => b.type === 'tool_use')) messages.pop();
    else break;
  }
}

// ---------------------------------------------------------------- voice

const Recognition = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
let rec = null;
const HEB = /[\u0590-\u05FF]/;

function voiceLang(text = '') {
  const l = prefs().lang;
  if (l !== 'auto') return l;
  if (text && HEB.test(text)) return 'he-IL';
  return navigator.language || 'en-US';
}

function listen(input, onDone) {
  if (!Recognition) return;
  if (rec) { rec.stop(); return; }
  stopSpeech();
  unlockSpeech();
  rec = new Recognition();
  rec.lang = voiceLang();
  rec.interimResults = true;
  rec.continuous = false;
  const before = input.value ? `${input.value} ` : '';
  let final = '';
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) final += e.results[i][0].transcript;
      else interim += e.results[i][0].transcript;
    }
    input.value = before + final + interim;
  };
  rec.onerror = (e) => { if (e.error !== 'no-speech' && e.error !== 'aborted') addBubble('note', e.error === 'not-allowed' ? 'Microphone access was blocked. Allow it in the browser settings.' : `Voice input: ${e.error}`); };
  rec.onend = () => {
    rec = null;
    panel.classList.remove('listening');
    if (final.trim()) onDone(true);
  };
  panel.classList.add('listening');
  rec.start();
}

// Text as it should sound: chord symbols and numerals read the way musicians say them.
const ROMAN = { i: 'one', ii: 'two', iii: 'three', iv: 'four', v: 'five', vi: 'six', vii: 'seven' };
const QUAL = { maj7: 'major seven', 'Δ': 'major seven', 'Δ7': 'major seven', m7b5: 'half-diminished', 'm7♭5': 'half-diminished', 'ø': 'half-diminished', 'ø7': 'half-diminished', m7: 'minor seven', '-7': 'minor seven', 7: 'seven', m: 'minor', dim7: 'diminished seven', '°7': 'diminished seven' };
function plain(md) {
  let t = md.replace(/\*\*|__|`|#+\s/g, '').replace(/^\s*[-*•]\s+/gm, '');
  // ii–V–I, ii-V, V7
  t = t.replace(/\b([iIvV]{1,3})(?:\s*[–-]\s*([iIvV]{1,3}))(?:\s*[–-]\s*([iIvV]{1,3}))?\b/g, (m, ...g) => g.slice(0, 3).filter((x) => typeof x === 'string').map((x) => ROMAN[x.toLowerCase()] || x).join(' '));
  // Chord symbols: Dm7, B♭maj7, Em7♭5, Eø, A7♭9, C7alt
  t = t.replace(/\b([A-G])(♭|♯|b|#)?(maj7|m7b5|m7♭5|m7|dim7|°7|ø7?|Δ7?|-7|7|m)(?:\s*\(?(♭|♯|b|#)(9|11|13)\)?)?(?![a-z])/g, (m, root, acc, q, a2, ext) => {
    const accName = { '♭': ' flat', b: ' flat', '♯': ' sharp', '#': ' sharp' }[acc] || '';
    const extName = ext ? ` ${{ '♭': 'flat', b: 'flat', '♯': 'sharp', '#': 'sharp' }[a2]} ${{ 9: 'nine', 11: 'eleven', 13: 'thirteen' }[ext]}` : '';
    return `${root}${accName} ${QUAL[q] || q}${extName}`;
  });
  // Degrees and note names: ♭9 → flat nine, B♭ → B flat
  t = t.replace(/([♭♯])(\d+)/g, (m, a, n) => `${a === '♭' ? 'flat' : 'sharp'} ${n}`);
  return t.replace(/\|/g, ',').replace(/♭/g, ' flat').replace(/♯/g, ' sharp').replace(/ø/g, ' half-diminished').replace(/→/g, ' to ').replace(/\s{2,}/g, ' ');
}

// The browser's voices differ a lot: the default is often a small, robotic
// one while far better ones are installed (Siri-quality "Enhanced"/"Premium"
// voices on Apple devices, "Natural" voices in Edge, Google voices in Chrome).
// Pick the best for the language unless the user chose one.
const allVoices = () => (window.speechSynthesis ? window.speechSynthesis.getVoices() : []);
// A voice's quality. Apple devices often give two voices the same name
// ("Ava"); the quality is only in the id, e.g. com.apple.voice.premium.en-US.Ava
// (older iOS: com.apple.ttsbundle.Samantha-premium = enhanced).
function voiceQuality(v) {
  const n = `${v.name} ${v.voiceURI}`.toLowerCase();
  if (/voice\.premium|\(premium\)/.test(n)) return 'Premium';
  if (/voice\.enhanced|\(enhanced\)|ttsbundle\.[a-z-]+-premium|enhanced/.test(n)) return 'Enhanced';
  if (/siri/.test(n)) return 'Siri';
  if (/natural|neural/.test(n)) return 'Natural';
  if (/google/.test(n)) return 'Google';
  if (/compact|super-compact/.test(n)) return 'Compact';
  return '';
}
function voiceScore(v) {
  const n = `${v.name} ${v.voiceURI}`.toLowerCase();
  let s = { Premium: 60, Enhanced: 50, Siri: 45, Natural: 50, Google: 30, Compact: -40, '': 0 }[voiceQuality(v)];
  if (/online/.test(n)) s += 20;
  if (/espeak|robot|\bfred\b|\bralph\b|\bjunior\b|\bkathy\b|zarvox|trinoids|albert|bad news|bells|boing|bubbles|cellos|whisper|wobble|jester|organ|superstar|good news|deranged|hysterical|eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley/.test(n)) s -= 80;
  if (!v.localService) s += 5; // network voices are usually the better ones
  if (v.default) s += 2;
  return s;
}
function bestVoice(lang) {
  const want = lang.slice(0, 2).toLowerCase();
  const chosen = prefs().voice;
  const list = allVoices();
  if (chosen) {
    const v = list.find((x) => x.voiceURI === chosen);
    if (v && v.lang.slice(0, 2).toLowerCase() === want) return v;
  }
  const same = list.filter((v) => v.lang.replace('_', '-').slice(0, 2).toLowerCase() === want);
  same.sort((a, b) => voiceScore(b) - voiceScore(a) || (b.lang === lang) - (a.lang === lang));
  return same[0] || null;
}

// ---------------------------------------------------------------- studio voices (OpenAI)
// The same four natural voices on every device. The OpenAI key stays in this
// browser, like the Claude key: never synced or shared.
const OPENAI_STORE = 'jazzlicks.openaiKey';
const STUDIO = [['nova', 'Nova', 'female'], ['shimmer', 'Shimmer', 'female'], ['onyx', 'Onyx', 'male'], ['ash', 'Ash', 'male']];
const openaiKey = () => { try { return localStorage.getItem(OPENAI_STORE) || ''; } catch (e) { return ''; } };
// The chosen studio voice id, or '' for the device's own voices.
function studioVoice() {
  const v = prefs().voice || '';
  if (v.startsWith('studio:')) return openaiKey() ? v.slice(7) : '';
  if (!v && openaiKey()) return 'nova'; // a key and no choice yet: use the studio voice
  return '';
}

// One <audio> element, unlocked by a tap, so iPhone lets it play later replies.
let player = null;
let cloud = null; // the reply being spoken: { aborts, stopped }
const SILENT = 'data:audio/mpeg;base64,//NAxAAAAANIAAAAAExBTUUDAAkIAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/80LEAAAAA0gAAAAATEFNRQMACQgABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/80DEAAAAA0gAAAAATEFNRQMACQgABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP/zQsQAAAADSAAAAABMQU1FAwAJCAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP/zQMQAAAADSAAAAABMQU1FAwAJCAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//NCxAAAAANIAAAAAExBTUUDAAkIAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//NAxAAAAANIAAAAAExBTUUDAAkIAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/80LEAAAAA0gAAAAATEFNRQMACQgABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
function audioEl() {
  if (!player) { player = new Audio(); player.preload = 'auto'; player.setAttribute('playsinline', ''); }
  return player;
}
function unlockAudio() {
  const a = audioEl();
  if (cloud && !cloud.stopped) return; // speaking: leave it
  try { a.src = SILENT; a.volume = 0; const p = a.play(); if (p) p.then(() => { a.pause(); a.volume = 1; }).catch(() => { a.volume = 1; }); } catch (e) { /* ignore */ }
}
function stopSpeech() {
  if (cloud) { cloud.stopped = true; cloud.aborts.forEach((c) => c.abort()); if (cloud.finish) cloud.finish(); cloud = null; }
  if (player) { player.pause(); player.removeAttribute('src'); }
  const ss = window.speechSynthesis;
  if (ss && (ss.speaking || ss.pending)) ss.cancel();
}

// Speech in pieces of a sentence or two: the first starts playing while the rest are made.
function chunks(text) {
  const parts = (text.match(/[^.!?;:\n]+[.!?;:]*\s*/g) || [text]).map((x) => x.trim()).filter(Boolean);
  const out = [];
  for (const p of parts) {
    if (out.length && out[out.length - 1].length + p.length < (out.length === 1 ? 120 : 400)) out[out.length - 1] += ` ${p}`;
    else out.push(p);
  }
  return out;
}
async function ttsFetch(input, voice, signal) {
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    signal,
    headers: { Authorization: `Bearer ${openaiKey()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice, input, response_format: 'mp3', instructions: 'A warm, relaxed jazz teacher talking with a student: natural, friendly and clear, at a conversational pace. Read chord names the way musicians say them.' }),
  });
  if (!res.ok) {
    let msg = `${res.status}`;
    try { const j = await res.json(); msg = j.error?.message || msg; } catch (e) { /* ignore */ }
    const err = new Error(res.status === 401 ? 'The OpenAI key was not accepted. Check it in ⚙.' : res.status === 429 ? `OpenAI: ${msg}` : `OpenAI voice error: ${msg}`);
    err.status = res.status;
    throw err;
  }
  return URL.createObjectURL(await res.blob());
}
function cloudSpeak(text, voice, onDone, report) {
  stopSpeech();
  const pieces = chunks(plain(text));
  const me = { aborts: [], stopped: false };
  cloud = me;
  let done = false;
  me.finish = () => { if (!done) { done = true; if (cloud === me) cloud = null; if (onDone) onDone(); } };
  if (!pieces.length) { me.finish(); return; }
  // Ask for all pieces at once, two at a time ahead of what is playing.
  const urls = pieces.map(() => null);
  const get = (k) => {
    if (urls[k]) return urls[k];
    const c = new AbortController();
    me.aborts.push(c);
    urls[k] = ttsFetch(pieces[k], voice, c.signal);
    return urls[k];
  };
  const a = audioEl();
  const play = async (k) => {
    if (me.stopped) return;
    if (k >= pieces.length) { me.finish(); return; }
    if (k + 1 < pieces.length) get(k + 1);
    let url;
    try { url = await get(k); } catch (e) {
      if (me.stopped || e.name === 'AbortError') return;
      if (report) report(`${e.message} Using this device's voice instead.`);
      else addBubble('note', `${e.message} Using this device's voice for now.`);
      cloud = null;
      deviceSpeak(pieces.slice(k).join(' '), onDone, report);
      done = true;
      return;
    }
    if (me.stopped) return;
    a.src = url;
    a.volume = 1;
    a.playbackRate = prefs().rate || 1;
    a.onended = () => { URL.revokeObjectURL(url); play(k + 1); };
    a.onerror = () => { URL.revokeObjectURL(url); play(k + 1); };
    try {
      await a.play();
      if (k === 0 && report) report(`Speaking with ${STUDIO.find((x) => x[0] === voice)?.[1] || voice}…`);
    } catch (e) {
      if (report) report('iPhone blocked the sound. Tap ▶ Test or 🔊 once, then try again.');
      else addBubble('note', 'Tap 🔊 once to let the chat speak (the phone blocked the sound).');
      me.finish();
    }
  };
  play(0);
}

// report(msg) is optional: the Test button uses it to show what happened.
let musicOn = false;
function speak(text, onDone, report) {
  // Music is playing: stay quiet (the reply is on screen).
  if (musicOn && !report) { if (onDone) onDone(); return; }
  const v = studioVoice();
  if (v) { cloudSpeak(text, v, onDone, report); return; }
  deviceSpeak(text, onDone, report);
}

function deviceSpeak(text, onDone, report) {
  let done = false;
  let guard = null;
  const finish = () => { if (!done) { done = true; clearTimeout(guard); if (onDone) onDone(); } };
  const ss = window.speechSynthesis;
  if (!ss) { if (report) report('This browser has no speech.'); finish(); return; }
  // Safari on iPhone drops speech that starts in the same moment as cancel():
  // only cancel when something is actually being said.
  if (ss.speaking || ss.pending) ss.cancel();
  if (ss.paused) ss.resume();
  const lang = voiceLang(text);
  let voice = bestVoice(lang);
  const parts = plain(text).match(/[^.!?;:\n]+[.!?;:]*\s*/g) || [plain(text)];
  const list = parts.map((x) => x.trim()).filter(Boolean);
  if (!list.length) { finish(); return; }
  let started = false;
  const say = (k) => {
    if (done || k >= list.length) { finish(); return; }
    const u = new SpeechSynthesisUtterance(list[k]);
    u.lang = voice ? voice.lang : lang;
    if (voice) u.voice = voice;
    u.rate = prefs().rate || 1;
    u.onstart = () => { if (!started) { started = true; if (report) report(`Speaking with ${voice ? voice.name : 'the default voice'}…`); } };
    // Next sentence on "end", or after a while if the browser never says "end".
    let moved = false;
    const next = () => { if (!moved) { moved = true; clearTimeout(t); say(k + 1); } };
    const t = setTimeout(() => { if (started) next(); }, (list[k].split(/\s+/).length / 2 / (prefs().rate || 1)) * 1000 + 3000);
    u.onend = next;
    u.onerror = (e) => {
      if (e.error === 'interrupted' || e.error === 'canceled') { finish(); return; }
      // A voice that can't be loaded: try again with the device's default voice.
      if (voice && !started) { voice = null; if (report) report(`That voice failed (${e.error}); trying the default voice…`); say(k); return; }
      if (report) report(`No sound: ${e.error}. Check the silent switch and volume.`);
      finish();
    };
    ss.speak(u);
  };
  say(0);
  // Nothing started after a few seconds: say so, and don't wait forever.
  setTimeout(() => { if (!started && !done && report) report('Nothing played. Check the side silent switch and the volume, then try again.'); }, 3000);
  const words = list.join(' ').split(/\s+/).length;
  guard = setTimeout(finish, (words / 2.2 / (prefs().rate || 1)) * 1000 + 6000);
}

function audioSession(type) {
  try { if (navigator.audioSession) navigator.audioSession.type = type; } catch (e) { /* not supported */ }
}

// ---------------------------------------------------------------- conversation mode
// Hands-free: listen continuously, send after a pause (longer if the sentence
// sounds unfinished), read the reply aloud, then listen again. The mic is off
// while the reply is spoken so it doesn't hear itself.
let convo = null; // { rec, timer, text, state }
const GO_ON = new Set(['and', 'or', 'but', 'so', 'the', 'a', 'an', 'to', 'of', 'in', 'on', 'over', 'with', 'from', 'into', 'then', 'um', 'uh', 'er', 'erm', 'like', 'because', 'if', 'plus', 'which', 'that', 'than', 'for', 'at', 'by', 'about', 'my', 'your', 'its', 'this', 'these', 'some', 'and then', 'ו', 'של', 'על', 'אז', 'אה', 'אמ', 'עם', 'את', 'ב', 'ל', 'או', 'אבל', 'כי', 'גם']);
const END_WORDS = /^(stop|stop listening|end|that's all|that is all|bye|goodbye|thanks that's all|עצור|די|תודה זה הכל|ביי)[.!]?$/i;

function waitFor(text) {
  const base = prefs().pause || 2000;
  const words = text.toLowerCase().replace(/[.,!?]/g, '').trim().split(/\s+/);
  const last = words[words.length - 1] || '';
  const last2 = words.slice(-2).join(' ');
  if (GO_ON.has(last) || GO_ON.has(last2)) return base + 1800; // sounds unfinished
  if (words.length < 2) return base + 700;
  return base;
}

function setConvoState(state, note = '') {
  if (!convo) return;
  convo.state = state;
  const st = panel.querySelector('.chat-status');
  const label = { listening: '● Listening… pause to send (tap to send now)', thinking: 'Thinking…', speaking: 'Speaking… tap to interrupt', tap: '🎤 Tap here to keep talking' }[state] || '';
  st.querySelector('.chat-status-text').textContent = note || label;
  panel.dataset.convo = state;
  panel.classList.toggle('listening', state === 'listening');
}

function startConvo() {
  if (!Recognition) return;
  if (!apiKey()) { openSettings(true); return; }
  if (rec) rec.stop();
  convo = { state: 'idle', rec: null, base: 0, seen: 0 };
  panel.classList.add('convo');
  panel.querySelector('.chat-status').hidden = false;
  setConvoState('listening');
  micOn(true);
}

function stopConvo(note) {
  if (!convo) return;
  const c = convo;
  convo = null;
  clearTimeout(c.timer);
  clearTimeout(c.watch);
  if (c.rec) { c.rec.onend = null; c.rec.onerror = null; try { c.rec.abort(); } catch (e) { /* ignore */ } }
  stopSpeech();
  panel.classList.remove('convo', 'listening');
  delete panel.dataset.convo;
  panel.querySelector('.chat-status').hidden = true;
  if (note) addBubble('note', note);
}

// The microphone stays on for the whole conversation: iPhone won't let a page
// turn it back on without a tap. While Claude thinks or speaks, what it hears
// is ignored (so it doesn't answer itself).
function micOn(byTap = false) {
  if (!convo || convo.rec) return;
  const input = panel.querySelector('.chat-input');
  const r = new Recognition();
  convo.rec = r;
  convo.base = 0;
  convo.seen = 0;
  r.lang = voiceLang();
  r.interimResults = true;
  r.continuous = true;
  let alive = false;
  const live = () => {
    if (!convo || convo.rec !== r) return;
    alive = true;
    clearTimeout(convo.watch);
    if (convo.state === 'tap') setConvoState('listening');
  };
  r.onstart = live;
  r.onaudiostart = live;
  r.onspeechstart = live;
  r.onresult = (e) => {
    if (!convo || convo.rec !== r) return;
    live();
    convo.seen = e.results.length;
    if (convo.state !== 'listening') return; // thinking or speaking: ignore
    // Some phones repeat earlier words in later results: keep the longest version of each.
    const pieces = [];
    for (let k = convo.base; k < e.results.length; k++) {
      const t = (e.results[k][0]?.transcript || '').trim();
      if (!t) continue;
      const last = pieces[pieces.length - 1];
      if (last !== undefined && t.toLowerCase().startsWith(last.toLowerCase())) pieces[pieces.length - 1] = t;
      else if (last !== undefined && last.toLowerCase().startsWith(t.toLowerCase())) continue;
      else pieces.push(t);
    }
    const text = pieces.join(' ').replace(/\s+/g, ' ').trim();
    if (!text) return;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    clearTimeout(convo.timer);
    convo.timer = setTimeout(submitConvo, waitFor(text));
  };
  r.onerror = (e) => {
    if (!convo || convo.rec !== r) return;
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      convo.rec = null;
      if (byTap && !convo.everOn) stopConvo('Microphone access was blocked. Allow it for this site (Settings → Safari → Microphone), then tap 🎧.');
      else needTap();
    }
  };
  // The browser ended it (silence, time limit, a sound playing): go on.
  r.onend = () => {
    if (!convo || convo.rec !== r) return;
    convo.rec = null;
    if (convo.state === 'listening' && input.value.trim()) submitConvo();
    if (convo && (convo.state === 'listening' || convo.state === 'tap')) setTimeout(() => { if (convo && !convo.rec) micOn(false); }, 300);
  };
  try {
    audioSession('play-and-record');
    r.start();
    convo.everOn = true;
  } catch (e) {
    convo.rec = null;
    needTap();
    return;
  }
  // Started without a tap and no sign of it working: offer the tap, but keep listening.
  clearTimeout(convo.watch);
  if (!byTap) convo.watch = setTimeout(() => { if (convo && convo.rec === r && !alive && convo.state === 'listening') needTap(); }, 4000);
}
function needTap() {
  if (!convo) return;
  setConvoState('tap');
}

function submitConvo() {
  if (!convo || convo.state !== 'listening') return;
  clearTimeout(convo.timer);
  const input = panel.querySelector('.chat-input');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  input.dispatchEvent(new Event('input'));
  convo.base = convo.seen; // what was heard so far is used up
  if (END_WORDS.test(text)) { stopConvo('Conversation ended.'); return; }
  setConvoState('thinking');
  send(text);
}

// Listen for the next thing you say.
function listenConvo() {
  if (!convo || busy) return;
  convo.base = convo.seen;
  const input = panel.querySelector('.chat-input');
  input.value = '';
  input.dispatchEvent(new Event('input'));
  setConvoState('listening');
  if (!convo.rec) micOn(false);
}

// After a reply: in conversation mode, say it and listen again.
function afterReply(spoken) {
  if (convo) {
    if (spoken.trim()) {
      setConvoState('speaking');
      speak(spoken, () => { if (convo && convo.state === 'speaking') listenConvo(); });
    } else listenConvo();
    return;
  }
  if (spoken.trim() && (prefs().speak || askedByVoice)) speak(spoken);
  askedByVoice = false;
}

// Tap the status line: interrupt the reply, stop the request, send now, or turn the mic back on.
function interruptConvo() {
  if (!convo) return;
  unlockSpeech();
  if (convo.state === 'speaking') { stopSpeech(); listenConvo(); }
  else if (convo.state === 'thinking' && stream) stream.abort();
  else if (convo.state === 'listening') submitConvo();
  else if (convo.state === 'tap' || convo.state === 'idle') {
    if (convo.rec) { const r = convo.rec; convo.rec = null; r.onend = null; try { r.abort(); } catch (e) { /* ignore */ } }
    convo.base = convo.seen = 0;
    setConvoState('listening');
    micOn(true);
  }
}

// ---------------------------------------------------------------- the panel

const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k);
  return e;
};

// Very small markdown: escape, then **bold**, *italic*, lists and line breaks.
function render(md) {
  const esc = md.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lines = esc.split('\n');
  let html = '';
  let inList = false;
  for (const ln of lines) {
    const li = ln.match(/^\s*(?:[-*•]|\d+\.)\s+(.*)$/);
    if (li) { if (!inList) { html += '<ul>'; inList = true; } html += `<li>${li[1]}</li>`; continue; }
    if (inList) { html += '</ul>'; inList = false; }
    html += ln.trim() ? `<p>${ln}</p>` : '';
  }
  if (inList) html += '</ul>';
  return html.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>');
}

function addBubble(who, text) {
  const list = panel.querySelector('.chat-log');
  const b = el('div', { class: `chat-msg ${who}`, dir: 'auto' });
  if (who === 'assistant') setBubbleText(b, text); else b.textContent = text;
  list.append(b);
  list.scrollTop = list.scrollHeight;
  panel.querySelector('.chat-empty')?.remove();
  return b;
}
function setBubbleText(b, text) {
  b.innerHTML = render(text);
  const list = panel.querySelector('.chat-log');
  list.scrollTop = list.scrollHeight;
}

// A small line under a reply for each thing the assistant did, with a link to it.
function actionChip(name, input, out) {
  const labels = {
    create_item: () => [`Created “${out.created.title}”`, out.created.id],
    generate_line: () => [`Generated “${out.created.title}”`, out.created.id],
    update_item: () => [`Changed “${out.updated.title}”`, out.updated.id],
    show_item: () => [`Showing “${out.shown}”${out.playing ? ' ▶' : ''}`, null],
    stop_playing: () => ['Stopped', null],
    ear_quiz: () => [{ start: 'Ear quiz started', next: 'Next chord', play: 'Played it again', check: out.correct ? `✓ ${out.answer} is right` : `✗ It was ${out.answer}`, reveal: `Answer: ${out.answer}`, status: 'Checked the quiz' }[input.action] || 'Ear quiz', null],
    play_lesson: () => [`Playing lesson ${out.lesson} ${input.part === 'exercise' ? 'exercise' : 'example'}${out.playing ? ' ▶' : ''}`, null],
    get_item: () => [`Read “${out.title}”`, null],
    list_items: () => [`Looked through ${Array.isArray(out) ? out.length : 0} item(s)`, null],
    get_lesson: () => [input.id ? `Read lesson ${input.id}` : 'Looked at the lessons', null],
  };
  const [text, id] = (labels[name] || (() => [name, null]))();
  const chip = el('div', { class: 'chat-chip' }, text,
    id ? el('button', { class: 'linkish', onclick: () => { revealApp(); app.show(id, false); } }, 'Show') : null,
    id ? el('button', { class: 'linkish', onclick: () => { revealApp(); app.play(id); } }, '▶ Play') : null);
  if (name === 'show_item' || name === 'play_lesson' || name === 'ear_quiz' || name === 'get_lesson' && input.show) revealApp();
  const log = panel.querySelector('.chat-log');
  log.append(chip);
  log.scrollTop = log.scrollHeight;
}

function setBusy(on) {
  panel.classList.toggle('busy', on);
  panel.querySelector('.chat-send').textContent = on ? '■' : '➤';
  panel.querySelector('.chat-send').setAttribute('aria-label', on ? 'Stop' : 'Send');
}

function openSettings(needKey = false) {
  const box = panel.querySelector('.chat-settings');
  box.hidden = false;
  if (needKey) box.querySelector('.chat-need').hidden = false;
  box.querySelector('input[type=password]').focus();
}

// Settings: studio voices (the same everywhere) or this device's own, and a test.
function voicePicker() {
  const sel = el('select', { 'aria-label': 'Voice' });
  const rate = el('select', { 'aria-label': 'Speed', onchange: (e) => setPrefs({ rate: Number(e.target.value) }) },
    ...[[0.9, 'Slower'], [1, 'Normal'], [1.1, 'Faster'], [1.25, 'Fast']].map(([v, t]) => el('option', { value: v, selected: (prefs().rate || 1) === v }, t)));
  const strip = (n) => n.replace(/\s*\((premium|enhanced|compact)\)/i, '');
  const keyInput = el('input', { type: 'password', placeholder: 'sk-…', autocomplete: 'off', value: openaiKey(), 'aria-label': 'OpenAI API key',
    onchange: () => { try { localStorage.setItem(OPENAI_STORE, keyInput.value.trim()); } catch (e) { /* ignore */ } fill(); } });
  const keyBox = el('label', { class: 'chat-field chat-openai' }, el('span', {}, 'OpenAI API key (for studio voices)'), keyInput,
    el('span', { class: 'chat-hint' }, 'From platform.openai.com → API keys. About 1–2 cents per minute of speech, billed by OpenAI. It stays in this browser only: not synced or shared.'));
  const fill = () => {
    const lang = voiceLang();
    const want = lang.slice(0, 2).toLowerCase();
    const list = allVoices().filter((v) => v.lang.replace('_', '-').slice(0, 2).toLowerCase() === want)
      .sort((a, b) => voiceScore(b) - voiceScore(a) || a.name.localeCompare(b.name));
    const chosen = prefs().voice || (openaiKey() ? 'studio:nova' : '');
    sel.innerHTML = '';
    sel.append(el('optgroup', { label: 'Studio voices: same on every device (OpenAI)' },
      ...STUDIO.map(([id, name, g]) => el('option', { value: `studio:${id}`, selected: chosen === `studio:${id}` }, `${name} · ${g}`))));
    const best = bestVoice(lang);
    sel.append(el('optgroup', { label: "This device's voices (free)" },
      el('option', { value: 'device', selected: chosen === '' || chosen === 'device' }, best ? `Best available (${strip(best.name)}${voiceQuality(best) ? ` · ${voiceQuality(best)}` : ''})` : 'Best available'),
      ...list.map((v) => { const q = voiceQuality(v); return el('option', { value: v.voiceURI, selected: chosen === v.voiceURI }, `${strip(v.name)}${q ? ` · ${q}` : ''}${v.lang !== lang ? ` · ${v.lang}` : ''}`); })));
    keyBox.hidden = !sel.value.startsWith('studio:');
    if (sel.value.startsWith('studio:') && !openaiKey()) testNote.textContent = 'Add your OpenAI key below to use the studio voices.';
  };
  sel.addEventListener('change', () => { setPrefs({ voice: sel.value === 'device' ? 'device' : sel.value }); fill(); });
  if (window.speechSynthesis) window.speechSynthesis.addEventListener('voiceschanged', fill);
  const details = el('details', { class: 'chat-voice-details' }, el('summary', {}, 'Device voice details'));
  details.addEventListener('toggle', () => {
    if (!details.open) return;
    details.querySelectorAll('pre, button').forEach((x) => x.remove());
    const rows = allVoices().map((v) => `${v.name} | ${v.lang} | ${v.voiceURI} | ${v.localService ? 'local' : 'online'}${v.default ? ' | default' : ''}`);
    const text = `${rows.length} voices\n${rows.join('\n')}`;
    details.append(el('pre', {}, text), el('button', { class: 'btn ghost', onclick: (e) => { navigator.clipboard?.writeText(text).then(() => { e.target.textContent = 'Copied'; }); } }, 'Copy'));
  });
  const testNote = el('span', { class: 'chat-hint chat-test-note' }, '');
  const test = el('button', { class: 'btn ghost', onclick: () => {
    unlockSpeech();
    testNote.textContent = studioVoice() ? 'Making the voice…' : 'Starting…';
    speak(voiceLang().startsWith('he') ? 'שלום! ככה אני נשמע. בוא נכתוב ליק.' : 'Hi! This is how I sound. Let\'s write a ii–V–I lick in F.', null, (m) => { testNote.textContent = m; });
  } }, '▶ Test');
  fill();
  return el('div', { class: 'chat-field' }, el('span', {}, 'Voice'),
    el('div', { class: 'chat-voice-row' }, sel, rate, test),
    testNote,
    keyBox,
    details);
}

function buildPanel() {
  const p = prefs();
  const input = el('textarea', { class: 'chat-input', rows: 1, dir: 'auto', placeholder: 'Ask, tap 🎤 to talk, or 🎧 for a conversation…', 'aria-label': 'Message' });
  const go = (byVoice = false) => { const t = input.value; input.value = ''; autosize(); askedByVoice = byVoice === true; send(t); };
  input.addEventListener('pointerdown', unlockSpeech);
  input.addEventListener('focus', unlockSpeech);
  const autosize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(140, input.scrollHeight)}px`; };
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(); } });
  const mic = el('button', { class: 'chat-mic', title: Recognition ? 'Talk (tap again to stop)' : 'Voice input isn\'t available in this browser (try Chrome or Safari)', 'aria-label': 'Talk', disabled: !Recognition, onclick: () => { stopConvo(); listen(input, go); } }, '🎤');
  const talkBtn = el('button', { class: 'chat-talk', title: Recognition ? 'Conversation: talk hands-free; it sends when you pause and answers aloud' : 'Voice isn\'t available in this browser (try Chrome or Safari)', 'aria-label': 'Conversation mode', disabled: !Recognition, onclick: () => { if (convo) stopConvo(); else { startConvo(); unlockSpeech(); } } }, '🎧');
  const sendBtn = el('button', { class: 'chat-send', 'aria-label': 'Send', onclick: () => { if (busy) { stream && stream.abort(); } else { unlockSpeech(); go(); } } }, '➤');

  const keyInput = el('input', { type: 'password', placeholder: 'sk-ant-…', autocomplete: 'off', value: apiKey(), 'aria-label': 'Anthropic API key' });
  const settings = el('div', { class: 'chat-settings', hidden: true },
    el('p', { class: 'chat-need', hidden: true }, 'To start, add your Anthropic API key.'),
    el('label', { class: 'chat-field' }, el('span', {}, 'Anthropic API key'), keyInput),
    el('p', { class: 'muted' }, 'Get one at console.anthropic.com → API keys (usage is billed to your Anthropic account). It stays in this browser only: it is not synced or shared with your sync link.'),
    el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: p.speak, class: 'chat-speak-check', onchange: (e) => { setPrefs({ speak: e.target.checked }); syncSpeak(); if (!e.target.checked) stopSpeech(); else unlockSpeech(); } }), 'Read replies aloud'),
    voicePicker(),
    el('label', { class: 'chat-field' }, el('span', {}, 'Conversation 🎧: send after a pause of'),
      el('select', { onchange: (e) => setPrefs({ pause: Number(e.target.value) }) },
        ...[[1200, '1.2 seconds'], [1600, '1.6 seconds'], [2000, '2 seconds'], [2500, '2.5 seconds'], [3000, '3 seconds']].map(([v, t]) => el('option', { value: v, selected: (prefs().pause || 2000) === v }, t)))),
    el('label', { class: 'chat-field' }, el('span', {}, 'Voice language'),
      el('select', { onchange: (e) => { setPrefs({ lang: e.target.value }); window.speechSynthesis?.dispatchEvent(new Event('voiceschanged')); } },
        ...[['auto', 'Automatic'], ['en-US', 'English'], ['he-IL', 'עברית']].map(([v, t]) => el('option', { value: v, selected: p.lang === v }, t)))),
    el('div', { class: 'chat-set-row' },
      el('button', { class: 'btn primary', onclick: () => {
        try { localStorage.setItem(KEY_STORE, keyInput.value.trim()); } catch (e) { /* ignore */ }
        settings.hidden = true;
        settings.querySelector('.chat-need').hidden = true;
      } }, 'Save'),
      el('button', { class: 'btn ghost', onclick: () => { messages = []; panel.querySelector('.chat-log').innerHTML = ''; panel.querySelector('.chat-log').append(emptyNote()); settings.hidden = true; } }, 'New conversation')));

  const emptyNote = () => el('div', { class: 'chat-empty' },
    el('p', {}, 'Ask about your licks, or have me write and change them. For example:'),
    ...['Create a minor ii–V–i in D', 'Analyse the degrees of example 3', 'Generate a line over Gm7 C7 Fmaj7, starting on D', 'Transpose this lick to B♭', 'What does lesson 5.1 teach?'].map((t) =>
      el('button', { class: 'chat-suggest', onclick: () => { unlockSpeech(); send(t); } }, t)));

  panel = el('aside', { class: 'chat-panel', 'aria-label': 'Assistant', hidden: true },
    el('header', { class: 'chat-head' },
      el('b', { class: 'chat-title', onclick: () => { if (isMini()) setMini(false); } }, 'Ask JazzLicks'),
      el('span', { class: 'chat-sub' }, 'Claude'),
      el('button', { class: `chat-icon chat-speak${p.speak ? ' on' : ''}`, title: 'Read replies aloud', 'aria-label': 'Read replies aloud', 'aria-pressed': String(!!p.speak), onclick: (e) => { const on = !prefs().speak; setPrefs({ speak: on }); syncSpeak(); if (on) { unlockSpeech(); speak(voiceLang().startsWith('he') ? 'הקראה פועלת.' : 'Reading replies aloud.'); } else stopSpeech(); } }, p.speak ? '🔊' : '🔇'),
      el('button', { class: 'chat-icon', title: 'Settings', 'aria-label': 'Settings', onclick: () => { settings.hidden = !settings.hidden; if (!settings.hidden) setMini(false); } }, '⚙'),
      el('button', { class: 'chat-icon chat-size', title: 'Make small: see the app while you chat', 'aria-label': 'Make the chat small', onclick: () => setMini(!isMini()) }, '▾'),
      el('button', { class: 'chat-icon', title: 'Close', 'aria-label': 'Close', onclick: () => toggle(false) }, '✕')),
    settings,
    el('div', { class: 'chat-log', 'aria-live': 'polite' }, emptyNote()),
    el('div', { class: 'chat-status', hidden: true },
      el('button', { class: 'chat-status-text', onclick: () => interruptConvo() }, ''),
      el('button', { class: 'linkish', onclick: () => stopConvo() }, 'End')),
    el('div', { class: 'chat-bar' }, talkBtn, mic, input, sendBtn));
  document.body.append(panel);
  // Small mode: keep the page clear of the chat, and keep the chat above the
  // on-screen keyboard (iPhone).
  if (window.ResizeObserver) new ResizeObserver(fitPage).observe(panel);
  if (window.visualViewport) {
    const lift = () => {
      const vv = window.visualViewport;
      const hidden = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      panel.style.bottom = isMini() && hidden > 0 ? `${hidden}px` : '';
    };
    window.visualViewport.addEventListener('resize', lift);
    window.visualViewport.addEventListener('scroll', lift);
  }
  if (prefs().mini) setMini(true, false);
}

function syncSpeak() {
  const on = !!prefs().speak;
  const b = panel.querySelector('.chat-speak');
  b.textContent = on ? '🔊' : '🔇';
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', String(on));
  const c = panel.querySelector('.chat-speak-check');
  if (c) c.checked = on;
}

const isMini = () => !!panel && panel.classList.contains('mini');
function fitPage() {
  const open = panel && !panel.hidden;
  document.body.classList.toggle('chat-mini', open && isMini());
  document.body.style.setProperty('--chat-h', open && isMini() ? `${panel.offsetHeight}px` : '0px');
}
// Small: a strip at the bottom with the latest messages and the input, the app visible above.
function setMini(on, remember = true) {
  panel.classList.toggle('mini', on);
  const b = panel.querySelector('.chat-size');
  b.textContent = on ? '▴' : '▾';
  b.title = on ? 'Make big' : 'Make small: see the app while you chat';
  b.setAttribute('aria-label', on ? 'Make the chat big' : 'Make the chat small');
  if (remember) setPrefs({ mini: on });
  const log = panel.querySelector('.chat-log');
  log.scrollTop = log.scrollHeight;
  fitPage();
}
// On a narrow screen, shrink the chat when it shows something so you can see it.
const narrow = () => window.matchMedia('(max-width: 900px)').matches;
function revealApp() {
  if (narrow() && !isMini()) setMini(true, false);
}

function toggle(open) {
  if (!panel) buildPanel();
  const on = open ?? panel.hidden;
  panel.hidden = !on;
  if (!on) stopConvo();
  document.body.classList.toggle('chat-open', on);
  fitPage();
  if (on) {
    if (!apiKey()) openSettings(true);
    else panel.querySelector('.chat-input').focus();
    getClient().catch(() => {}); // load the SDK in the background
  }
}

/** Set up the chat button. `api` gives access to the app (see app.js). */
export function initAssistant(api) {
  app = api;
  window.addEventListener('jazzlicks:cue', () => {
    if (busy) return; // the chat itself asked for it
    const wasSpeaking = convo && convo.state === 'speaking';
    stopSpeech();
    if (wasSpeaking) listenConvo();
  });
  window.addEventListener('jazzlicks:music', (e) => {
    musicOn = e.detail === 'playing';
    if (!musicOn) return;
    const wasSpeaking = convo && convo.state === 'speaking';
    stopSpeech();
    if (wasSpeaking) listenConvo();
  });
  const btn = document.getElementById('chat-btn');
  if (btn) btn.addEventListener('click', () => toggle());
}

// For tests.
export const _internals = { waitFor, plain, parseBars, describe: (p) => describe(p), RUN, validate, TOOLS, render, viewNote, noteStr };
