// The Study course: bebop lines step by step. Each lesson has an idea, an
// example to hear, an exercise lick with the chords set, checks that look at
// the line you write, and practice steps.
import { MEASURE_TICKS, midi, chordText } from './music.js';
import { lineFacts, generateLine } from './analyse.js';

const ch = (s) => {
  const m = s.match(/^([A-G][b#]?)(maj7|m7b5|m7|7)$/);
  return { root: m[1], quality: m[2] };
};
// "Dm7 G7 | Cmaj7 | -" → measures with chords and no notes.
export function barsOf(spec) {
  return spec.split('|').map((bar) => {
    const cs = bar.trim().split(/\s+/).filter((c) => c && c !== '-').map(ch);
    return { chords: [cs[0] || null, cs[1] || null], notes: [] };
  });
}
const N = (name, dur = '8', extra = {}) => {
  const m = name.match(/^([A-G])(b|#)?(\d)$/);
  return { rest: false, step: m[1], alter: m[2] === 'b' ? -1 : m[2] === '#' ? 1 : 0, oct: Number(m[3]), dur, dots: 0, tie: false, ...extra };
};
const line = (spec) => spec.split('|').map((bar) => bar.trim().split(/\s+/).filter(Boolean).map((t) => {
  const [n, d] = t.split('/');
  if (n === 'r') return { rest: true, dur: d || '8', dots: 0, tie: false };
  return N(n, d || '8');
}));

// ---------------------------------------------------------------- checks

const TICKS = (n) => ({ 16: 6, 8: 12, q: 24, h: 48, w: 96 }[n.dur] || 12) * (n.trip ? 2 / 3 : 1) * (n.dots ? 1.5 : 1);
const GUIDE = ['3', '♭3', '7', '♭7'];

function runs(notes) {
  const out = [];
  let len = 1;
  let dir = 0;
  for (let k = 1; k < notes.length; k++) {
    const d = Math.sign(notes[k].midi - notes[k - 1].midi);
    if (!d) { len++; continue; }
    if (dir === 0 || d === dir) { len++; dir = d; } else { out.push(len); len = 2; dir = d; }
  }
  if (notes.length) out.push(len);
  return out;
}

// Each check: (facts, param) → { ok, detail }.
const CHECKS = {
  minNotes: { label: (n) => `At least ${n} notes`, run: (f, n) => ({ ok: f.notes.length >= n, detail: `${f.notes.length} notes` }) },
  eighths: {
    label: (p) => `Mostly swing 8ths (${p}% or more)`,
    run: (f, p) => {
      const share = f.notes.length ? Math.round((f.notes.filter((x) => x.n.dur === '8' && !x.n.trip).length / f.notes.length) * 100) : 0;
      return { ok: share >= p, detail: `${share}% 8ths` };
    },
  },
  allChordTones: {
    label: () => 'Every note is a chord tone (1, 3, 5 or 7)',
    run: (f) => {
      const bad = f.notes.filter((x) => x.chord && !x.chordTone);
      return { ok: f.notes.length > 0 && !bad.length, detail: bad.length ? `${bad.length} note(s) outside the chord, e.g. a ${bad[0].degree}` : 'all chord tones' };
    },
  },
  beatTones: {
    label: (p) => `Chord tones on the beat (${p}% or more)`,
    run: (f, p) => ({ ok: (f.stats.beatPct || 0) >= p, detail: `${f.stats.beatPct ?? 0}% of notes on the beat are chord tones` }),
  },
  guideOnly: {
    label: () => 'Only 3rds and 7ths',
    run: (f) => {
      const bad = f.notes.filter((x) => x.chord && !GUIDE.includes(x.degree));
      return { ok: f.notes.length > 0 && !bad.length, detail: bad.length ? `${bad.length} note(s) that aren't a 3rd or 7th` : 'all guide tones' };
    },
  },
  guideChanges: {
    label: () => 'Every chord change reached by a 3rd or 7th, by step',
    run: (f) => ({ ok: f.stats.guide.total > 0 && f.stats.guide.ok === f.stats.guide.total, detail: `${f.stats.guide.ok} of ${f.stats.guide.total} changes` }),
  },
  stepwise: {
    label: (p) => `Mostly stepwise (${p}% of moves are half or whole steps)`,
    run: (f, p) => {
      const iv = f.notes.slice(1).map((x, k) => Math.abs(x.midi - f.notes[k].midi));
      const share = iv.length ? Math.round((iv.filter((d) => d >= 1 && d <= 2).length / iv.length) * 100) : 0;
      return { ok: share >= p, detail: `${share}% steps` };
    },
  },
  chromPassing: {
    label: (n) => `At least ${n} chromatic note${n > 1 ? 's' : ''} (outside the chord's scale)`,
    run: (f, n) => {
      const c = f.notes.filter((x) => x.chord && !x.inScale).length;
      return { ok: c >= n, detail: `${c} chromatic` };
    },
  },
  chromOffBeat: {
    label: () => 'Chromatic notes fall off the beat (on the "and"s)',
    run: (f) => {
      const bad = f.notes.filter((x) => x.chord && !x.inScale && x.onBeat);
      return { ok: !bad.length, detail: bad.length ? `${bad.length} chromatic note(s) on a beat` : 'all off the beat' };
    },
  },
  approaches: { label: (n) => `At least ${n} chromatic approach${n > 1 ? 'es' : ''} into a chord tone`, run: (f, n) => ({ ok: f.stats.approaches >= n, detail: `${f.stats.approaches} found` }) },
  approachAbove: {
    label: () => 'At least one approach from a half step above',
    run: (f) => {
      const c = f.notes.filter((x, k) => x.role === 'approach' && f.notes[k + 1] && f.notes[k + 1].midi < x.midi).length;
      return { ok: c >= 1, detail: `${c} from above` };
    },
  },
  enclosures: { label: (n) => `At least ${n} enclosure${n > 1 ? 's' : ''}`, run: (f, n) => ({ ok: f.stats.enclosures >= n, detail: `${f.stats.enclosures} found` }) },
  arp3579: {
    label: (n) => `Start ${n} bar${n > 1 ? 's' : ''} with the 3-5-7-9 arpeggio going up`,
    run: (f, n) => {
      let c = 0;
      const bars = new Map();
      f.notes.forEach((x) => { const b = Math.floor(x.tick / MEASURE_TICKS); if (!bars.has(b)) bars.set(b, []); bars.get(b).push(x); });
      for (const ns of bars.values()) {
        const d = ns.slice(0, 4).map((x) => x.degree);
        const up = ns.slice(0, 4).every((x, k, a) => k === 0 || x.midi > a[k - 1].midi);
        if (d.length === 4 && up && ['3', '♭3'].includes(d[0]) && ['5', '♭5'].includes(d[1]) && ['7', '♭7'].includes(d[2]) && d[3] === '9') c++;
      }
      return { ok: c >= n, detail: `${c} bar(s)` };
    },
  },
  arpUpScaleDown: {
    label: () => 'An arpeggio going up, answered by a scale coming down',
    run: (f) => ({ ok: shapeFound(f.notes, 1), detail: shapeFound(f.notes, 1) ? 'found' : 'not found yet' }),
  },
  scaleUpArpDown: {
    label: () => 'A scale going up, answered by an arpeggio coming down',
    run: (f) => ({ ok: shapeFound(f.notes, -1), detail: shapeFound(f.notes, -1) ? 'found' : 'not found yet' }),
  },
  turns: {
    label: ([lo, hi, n]) => `Change direction at least ${n} times, with runs of ${lo}–${hi} notes`,
    run: (f, [lo, hi, n]) => {
      const r = runs(f.notes);
      const turnsN = Math.max(0, r.length - 1);
      const longest = Math.max(0, ...r);
      return { ok: turnsN >= n && longest <= hi, detail: `${turnsN} turns, longest run ${longest}` };
    },
  },
  leap: {
    label: () => 'A leap of a 6th or more, then turning back',
    run: (f) => {
      const ok = f.notes.some((x, k) => {
        if (k === 0 || !f.notes[k + 1]) return false;
        const jump = x.midi - f.notes[k - 1].midi;
        return Math.abs(jump) >= 8 && Math.sign(f.notes[k + 1].midi - x.midi) === -Math.sign(jump);
      });
      return { ok, detail: ok ? 'found' : 'not found yet' };
    },
  },
  offStarts: {
    label: (n) => `At least ${n} phrase${n > 1 ? 's' : ''} starting off the beat (on an "and")`,
    run: (f, n) => ({ ok: f.stats.offStarts >= n, detail: `${f.stats.offStarts} of ${f.stats.starts} phrases` }),
  },
  phrases: {
    label: (n) => `At least ${n} phrases, with a rest of a quarter or more between them`,
    run: (f, n) => {
      let c = f.notes.length ? 1 : 0;
      for (let k = 1; k < f.notes.length; k++) if (f.notes[k].tick - (f.notes[k - 1].tick + f.notes[k - 1].len) >= 24) c++;
      return { ok: c >= n, detail: `${c} phrase(s)` };
    },
  },
  dooDat: {
    label: (n) => `At least ${n} phrase${n > 1 ? 's' : ''} ending in a doo-dat: a drop of a 4th or more to a short chord tone, then a rest`,
    run: (f, n) => {
      const c = dooDats(f).length;
      return { ok: c >= n, detail: `${c} found` };
    },
  },
  anticipation: { label: () => 'An anticipation (a note of the next chord an 8th early, tied over)', run: (f) => ({ ok: f.stats.anticipations >= 1, detail: `${f.stats.anticipations} found` }) },
  triplet: {
    label: () => 'A triplet turn',
    run: (f) => { const c = f.notes.filter((x) => x.n.trip).length; return { ok: c >= 2, detail: c ? 'found' : 'none yet' }; },
  },
  tension: {
    label: () => 'A ♭9, ♯9 or ♭13 on the dominant chord, resolving by step',
    run: (f) => {
      const ok = f.notes.some((x, k) => x.chord && x.chord.quality === '7' && ['♭9', '♯9', '♭13'].includes(x.degree)
        && f.notes[k + 1] && Math.abs(f.notes[k + 1].midi - x.midi) <= 2 && f.notes[k + 1].chordTone);
      return { ok, detail: ok ? 'found' : 'not found yet' };
    },
  },
};

// Phrase endings that are doo-dats: the last note of a phrase is an 8th or
// shorter, a chord tone, a 4th to an octave below the note before it (with no
// gap between them), and a rest of an 8th or more follows (or the lick ends).
function dooDats(f) {
  const ns = f.notes;
  const total = f.total;
  const out = [];
  ns.forEach((x, k) => {
    if (k === 0) return;
    const prev = ns[k - 1];
    const nextTick = ns[k + 1] ? ns[k + 1].tick : (ns[0].tick + total);
    const drop = prev.midi - x.midi;
    if (x.len <= 12 && x.chordTone && drop >= 5 && drop <= 12
      && x.tick - (prev.tick + prev.len) <= 0 && nextTick - (x.tick + x.len) >= 12) out.push(x);
  });
  return out;
}

// Arpeggio (skips) one way, then scale steps the other way. dir 1: arpeggio
// up then scale down; dir -1: scale up then arpeggio down.
function shapeFound(notes, dir) {
  const iv = notes.slice(1).map((x, k) => x.midi - notes[k].midi);
  const skipUp = (a) => a >= 3 && a <= 5;
  const skipDown = (a) => a <= -3 && a >= -5;
  const stepUp = (a) => a >= 1 && a <= 2;
  const stepDown = (a) => a <= -1 && a >= -2;
  const [first, second, need] = dir > 0 ? [skipUp, stepDown, 3] : [stepUp, skipDown, 2];
  for (let k = 0; k + 1 < iv.length; k++) {
    if (!(first(iv[k]) && first(iv[k + 1]))) continue;
    // the answer starts within a couple of notes of the turn
    for (let j = k + 2; j <= k + 4 && j + need <= iv.length; j++) {
      if (iv.slice(j, j + need).every(second)) return true;
    }
  }
  return false;
}

export function runChecks(phrase, lesson) {
  const f = lineFacts(phrase);
  return lesson.checks.map(([id, param]) => {
    const c = CHECKS[id];
    const r = c.run(f, param);
    return { label: c.label(param), ...r };
  });
}

// ---------------------------------------------------------------- examples

// Lay notes into bars, splitting (and tying) a note that would cross a bar line.
function placeNotes(measures, start, notes) {
  let tick = start;
  for (const n of notes) {
    let len = TICKS(n);
    let m = Math.floor(tick / MEASURE_TICKS);
    if (m >= measures.length) break;
    const room = (m + 1) * MEASURE_TICKS - tick;
    if (len > room && !n.rest) {
      const first = { ...n, dur: room === 24 ? 'q' : room === 12 ? '8' : '8', dots: 0, tie: true };
      measures[m].notes.push(first);
      tick += room;
      m++;
      len -= room;
      if (m >= measures.length) break;
      measures[m].notes.push({ ...n, dur: len === 24 ? 'q' : len === 48 ? 'h' : '8', dots: 0 });
      tick += len;
      continue;
    }
    measures[m].notes.push(n.rest ? { rest: true, dur: n.dur, dots: 0, tie: false }
      : { rest: false, step: n.step, alter: n.alter, oct: n.oct, dur: n.dur || '8', dots: n.dots || 0, tie: !!n.tie, ...(n.trip ? { trip: true } : {}) });
    tick += len;
  }
}

function example(base, spec) {
  const p = { id: `example-${base.id}`, title: 'Example', keySig: spec.key || base.keySig, tempo: base.tempo || 150, instrument: 'piano', style: 'swing', chords: 'comp', bass: true, drums: true, loop: false, degrees: true, analyse: true, measures: barsOf(spec.chords) };
  if (spec.notes) {
    line(spec.notes).forEach((bar, k) => { if (p.measures[k]) p.measures[k].notes = bar; });
    return p;
  }
  // Generated: start on a note, then let the line generator write the rest.
  p.measures[0].notes = [N(spec.start)];
  const g = generateLine(p, 0, 0, 'all', spec.gen, spec.seed || 1);
  if (g) placeNotes(p.measures, TICKS(p.measures[0].notes[0]), g.wrap ? g.notes : [...g.notes, g.land]);
  return p;
}

// ---------------------------------------------------------------- the course

const PLAIN = { breaks: false, leaps: false, rhythm: false, durations: false };
const L = (o) => o;

export const UNITS = [
  {
    id: 'u1', title: 'Time & chord tones', lessons: [
      L({
        id: '1.1', title: 'Swing 8ths', keySig: 'C', exercise: 'Cmaj7 | Cmaj7',
        goal: 'Play a steady line of swung 8ths using only the notes of the chord.',
        text: ['Bebop lines are built from 8th notes that swing: long–short, with the "and" of each beat a little late and lightly accented.', 'Before thinking about notes, get the time: tap your foot on 2 and 4 and keep the 8ths even inside each beat.'],
        listen: 'how the off-beats lean forward, and how the line never stops for breath.',
        example: { chords: 'Cmaj7 | Cmaj7', notes: 'E4 G4 B4 C5 E5 C5 B4 G4 | E4 G4 B4 C5 E5 G5 E5 C5' },
        checks: [['minNotes', 12], ['eighths', 90], ['allChordTones']],
        practice: ['Play it along with the band (Bass + Drums on) at 120 bpm, then 160.', 'In the exercise\'s settings row, set Practice to Speed up and press ▶: it gets 4 bpm faster each time round. Stay relaxed.'],
      }),
      L({
        id: '1.2', title: 'The four arpeggios', keySig: 'F', exercise: 'Fmaj7 | Dm7 | Gm7 | C7',
        goal: 'Know maj7, m7, 7 and m7♭5 (ø) arpeggios by ear and under the fingers.',
        text: ['Every chord symbol is a set of four notes: 1, 3, 5, 7. maj7 has a major 3rd and major 7th, m7 a minor 3rd and ♭7, 7 a major 3rd and ♭7, and ø (m7♭5) a minor 3rd, ♭5 and ♭7.', 'Bebop players don\'t only play them from the root: start from the 3rd, 5th or 7th too, up or down.'],
        listen: 'the colour of each chord quality.',
        example: { key: 'C', chords: 'Dm7 | G7 | Cmaj7 | Bm7b5', notes: 'D4 F4 A4 C5 F5 C5 A4 F4 | B3 D4 F4 G4 B4 G4 F4 D4 | E4 G4 B4 C5 E5 C5 B4 G4 | B3 D4 F4 A4 D5 A4 F4 D4' },
        checks: [['allChordTones'], ['minNotes', 24]],
        practice: ['Write a different inversion in each bar (start on 3, then 5, then 7).', 'In the exercise\'s settings row, set Practice to 12 keys and press ▶: it goes round all 12 keys.'],
      }),
      L({
        id: '1.3', title: 'Chord tones on the beat', keySig: 'C', exercise: 'Dm7 | G7 | Cmaj7 | Cmaj7',
        goal: 'Put chord tones on the beats and let other notes fill the "and"s.',
        text: ['The core rule of bebop: on beats 1, 2, 3 and 4 the line sits on a chord tone. The notes in between can be scale notes, passing notes or chromatic notes.', 'That\'s what makes a line sound "inside" the harmony even when it uses lots of notes.'],
        listen: 'the chord tones on the beat (green with Analyse on) holding the line up.',
        example: { chords: 'Dm7 | G7 | Cmaj7 | Cmaj7', notes: 'D4 E4 F4 G4 A4 B4 C5 D5 | B4 C5 D5 E5 F5 E5 D5 C5 | B4 A4 G4 F4 E4 D4 C4 D4 | E4 G4 B4 C5 E5/h' },
        checks: [['beatTones', 90], ['minNotes', 20], ['eighths', 80]],
        practice: ['Tick Analyse while you write: aim for green on every beat.', 'Then loop it with the band and play it from memory.'],
      }),
    ],
  },
  {
    id: 'u2', title: 'Guide tones', lessons: [
      L({
        id: '2.1', title: '3rds and 7ths', keySig: 'C', exercise: 'Dm7 | G7 | Cmaj7 | Cmaj7',
        goal: 'Connect the chords with only their 3rds and 7ths, moving by half or whole step.',
        text: ['The 3rd and 7th say what a chord is. Through a ii–V–I they form a smooth inner voice: the 7th of one chord falls a step to the 3rd of the next.', 'This "guide-tone line" is the skeleton that great bebop lines decorate.'],
        listen: 'how two notes per chord already outline the whole progression.',
        example: { chords: 'Dm7 | G7 | Cmaj7 | Cmaj7', notes: 'F4/h C5/h | B4/h F4/h | E4/h B4/h | E4/h B4/h' },
        checks: [['guideOnly'], ['guideChanges'], ['minNotes', 6]],
        practice: ['Sing the guide tones while the band plays.', 'Write the same line starting on the 7th instead of the 3rd.'],
      }),
      L({
        id: '2.2', title: 'Guide tones in a line', keySig: 'F', exercise: 'Gm7 | C7 | Fmaj7 | Fmaj7',
        goal: 'Write 8th-note lines that land on a 3rd or 7th at every chord change.',
        text: ['Now hide the guide-tone line inside a stream of 8ths: plan where you land (3rd or 7th of the next chord, on beat 1) and fill the bar before it.', 'Work backwards from the target: that\'s how you know where to start.'],
        listen: 'the arrival on beat 1 of each bar.',
        example: { chords: 'Gm7 | C7 | Fmaj7 | Fmaj7', start: 'D5', gen: { ...PLAIN, into: 'plain', chrom: 'low', shape: 'arpUp' }, seed: 2 },
        checks: [['guideChanges'], ['beatTones', 75], ['minNotes', 20]],
        practice: ['Use the coach (Analyse on, select a note): look at where your line will land.', 'In the exercise\'s settings row, set Practice to 12 keys and press ▶: it goes round all 12 keys.'],
      }),
    ],
  },
  {
    id: 'u3', title: 'Scales & the chromatic passing note', lessons: [
      L({
        id: '3.1', title: 'Chord scales', keySig: 'C', exercise: 'Dm7 | G7 | Cmaj7 | Cmaj7',
        goal: 'Run the right scale over each chord: Dorian on m7, Mixolydian on 7, Ionian on maj7, Locrian on ø.',
        text: ['Scales fill the space between chord tones. Start a run on a chord tone, on the beat, and move by step.', 'Notice that a plain 7-note scale in 8ths quickly drifts: after a few notes the chord tones fall on the "and"s instead of the beats.'],
        listen: 'when a scale run lands well on the next chord and when it doesn\'t.',
        example: { chords: 'Dm7 | G7 | Cmaj7 | Cmaj7', notes: 'C5 B4 A4 G4 F4 E4 D4 C4 | B3 C4 D4 E4 F4 G4 A4 B4 | C5 B4 A4 G4 F4 E4 D4 C4 | E4/h r/h' },
        checks: [['stepwise', 70], ['minNotes', 20]],
        practice: ['Run each scale from every chord tone, up and down.', 'Use the coach\'s "Keep going down the scale" to see where a run lands.'],
      }),
      L({
        id: '3.2', title: 'The bebop rule: one chromatic note', keySig: 'F', exercise: 'Gm7 | C7 | Fmaj7 | Fmaj7',
        goal: 'Add a chromatic passing note on an off-beat so the chord tones stay on the beats.',
        text: ['Fix the drifting scale with one extra note: a chromatic step between two scale notes a whole step apart, on the "and". It delays the run by an 8th, so the chord tones are back on the beats.', 'That\'s the "bebop scale" idea, and the answer to "when do I use chromatics?": when you need a chord tone to land on the beat.',
          'In the example, a scale run down from the root of [[Gm7]] would put [[E]] and [[C]] on the beats; the extra [[F♯]] between [[G]] and [[F]] puts [[F]], [[D]] and [[B♭]] there instead. Over [[C7]], [[B]] between [[C]] and [[B♭]] does the same: [[C]], [[B♭]], [[G]], [[E]] on the beats. Then the line arpeggiates [[Fmaj7]] and ends.'],
        listen: 'the chromatic note sliding by on the off-beat.',
        example: { chords: 'Gm7 | C7 | Fmaj7 | Fmaj7', notes: 'G5 F#5 F5 E5 D5 C5 Bb4 A4 | C5 B4 Bb4 A4 G4 F4 E4 G4 | A4 C5 E5 G5 A5 G5 F5 E5 | C5 A4 F4/q r/h' },
        checks: [['chromPassing', 2], ['chromOffBeat'], ['beatTones', 75]],
        practice: ['Descend a scale from the 7th of each chord, adding one chromatic note.', 'The coach\'s "add one chromatic passing note" shows the exact spot.'],
      }),
    ],
  },
  {
    id: 'u4', title: 'Approach notes', lessons: [
      L({
        id: '4.1', title: 'Approach from below', keySig: 'C', exercise: 'Dm7 | G7 | Cmaj7 | Cmaj7',
        goal: 'Step into each new chord\'s 3rd from a half step below, on the "and" of 4.',
        text: ['A chromatic approach note points at its target. Played on the last "and" before a change, it makes the arrival on beat 1 feel inevitable.', 'Plan the target first (3rd or 7th of the next chord), then put the note a half step below it right before.'],
        listen: 'the pull of the half step into the new chord.',
        example: { chords: 'Dm7 | G7 | Cmaj7 | Cmaj7', start: 'A4', gen: { ...PLAIN, into: 'approach', chrom: 'low', shape: 'arpUp' }, seed: 5 },
        checks: [['approaches', 2], ['guideChanges']],
        practice: ['Do it into the 3rd, then into the 7th of each chord.', 'In the exercise\'s settings row, set Practice to 12 keys and press ▶: it goes round all 12 keys.'],
      }),
      L({
        id: '4.2', title: 'From above, and mixing both', keySig: 'F', exercise: 'Gm7 | C7 | Fmaj7 | Fmaj7',
        goal: 'Approach targets from a half step above as well as below.',
        text: ['From above sounds darker and more "falling"; from below, brighter and "lifting". Good lines mix both.', 'Approach notes can also target chord tones in the middle of a bar, not only at changes.'],
        listen: 'the different colour of approaches from above.',
        example: { chords: 'Gm7 | C7 | Fmaj7 | Fmaj7', start: 'B4', gen: { ...PLAIN, into: 'approach', chrom: 'med', shape: 'scaleUp' }, seed: 11 },
        checks: [['approaches', 3], ['approachAbove']],
        practice: ['Write one line approaching every target from above, then one from below.'],
      }),
    ],
  },
  {
    id: 'u5', title: 'Enclosures', lessons: [
      L({
        id: '5.1', title: 'Above, below, target', keySig: 'G', exercise: 'Am7 | D7 | Gmaj7 | Gmaj7',
        goal: 'Circle the target: the scale note above, the half step below, then the target on the beat.',
        text: ['An enclosure surrounds a chord tone before landing on it. The most common one: scale note above, chromatic note below, target.', 'It takes two 8ths, so it starts on beat 4 to land on beat 1.'],
        listen: 'the little "circling" figure before each new chord.',
        example: { chords: 'Am7 | D7 | Gmaj7 | Gmaj7', start: 'C5', gen: { ...PLAIN, into: 'enclosure', chrom: 'low', shape: 'arpUp' }, seed: 2 },
        checks: [['enclosures', 2], ['guideChanges']],
        practice: ['Enclose the 3rd of every chord, then the 7th.', 'In the exercise\'s settings row, set Practice to 12 keys and press ▶: it goes round all 12 keys.'],
      }),
      L({
        id: '5.2', title: 'Enclosures inside the bar', keySig: 'C', exercise: 'Dm7 | G7 | Cmaj7 | Cmaj7',
        goal: 'Use enclosures to land chord tones on beats inside the bar too.',
        text: ['Enclosures aren\'t only for chord changes: any chord tone on a beat can be circled. Try below-then-above too, or two chromatic notes around the target.'],
        listen: 'how enclosures give the line its typical bebop "zig-zag".',
        example: { chords: 'Dm7 | G7 | Cmaj7 | Cmaj7', start: 'E5', gen: { ...PLAIN, into: 'enclosure', chrom: 'med', shape: 'mixed' }, seed: 1 },
        checks: [['enclosures', 3]],
        practice: ['Put one enclosure in every bar.'],
      }),
    ],
  },
  {
    id: 'u6', title: 'Arpeggio shapes', lessons: [
      L({
        id: '6.1', title: 'From the 3rd: 3-5-7-9', keySig: 'F', exercise: 'Gm7 | C7 | Fmaj7 | Fmaj7',
        goal: 'Start a bar with the arpeggio from the 3rd: 3, 5, 7, 9.',
        text: ['Playing the arpeggio from the 3rd up to the 9th outlines the chord without the root, which sounds more modern. Over [[Gm7]] that\'s [[B♭]], [[D]], [[F]], [[A]]: a [[B♭maj7]] arpeggio.', 'It reaches up high fast, which sets up a long scale coming down.'],
        listen: 'the bright 9th at the top of the arpeggio.',
        example: { chords: 'Gm7 | C7 | Fmaj7 | Fmaj7', notes: 'Bb4 D5 F5 A5 G5 F5 E5 D5 | E5 G5 Bb5 D6 C6 Bb5 A5 G5 | A4 C5 E5 G5 F5 E5 D5 C5 | A4/h r/h' },
        checks: [['arp3579', 2]],
        practice: ['Do 3-5-7-9 on every chord of a ii–V–I, in 12 keys.'],
      }),
      L({
        id: '6.2', title: 'Arpeggio up, scale down', keySig: 'C', exercise: 'Dm7 | G7 | Cmaj7 | Cmaj7',
        goal: 'Climb by arpeggio, then answer with a scale coming down.',
        text: ['The classic bebop shape: skips going up cover range quickly; steps coming down give room to place chord tones on the beats (with a chromatic note when needed).'],
        listen: 'the "up quickly, down slowly" shape.',
        example: { chords: 'Dm7 | G7 | Cmaj7 | Cmaj7', start: 'D4', gen: { ...PLAIN, shape: 'arpUp', into: 'mix', turnMin: 3, turnMax: 6 }, seed: 2 },
        checks: [['arpUpScaleDown'], ['beatTones', 70]],
        practice: ['Generator: Shape → Arpeggio ↑ scale ↓, then write your own version.'],
      }),
      L({
        id: '6.3', title: 'Scale up, arpeggio down', keySig: 'C', exercise: 'Dm7 | G7 | Cmaj7 | Cmaj7',
        goal: 'The reverse: run up a scale, then fall through an arpeggio.',
        text: ['Reversing the shape keeps lines from sounding predictable. A falling arpeggio often ends a phrase nicely on a low chord tone.'],
        listen: 'the arpeggio "cascading" down.',
        example: { chords: 'Dm7 | G7 | Cmaj7 | Cmaj7', start: 'D4', gen: { ...PLAIN, shape: 'scaleUp', into: 'mix', turnMin: 3, turnMax: 6 }, seed: 3 },
        checks: [['scaleUpArpDown'], ['beatTones', 70]],
        practice: ['Alternate the two shapes bar by bar.'],
      }),
    ],
  },
  {
    id: 'u7', title: 'Line shape', lessons: [
      L({
        id: '7.1', title: 'Turn every 2–6 notes', keySig: 'F', exercise: 'Gm7 | C7 | Fmaj7 | Fmaj7',
        goal: 'Keep the line moving in waves: change direction every 2 to 6 notes.',
        text: ['Long one-way runs sound like exercises. Real lines turn often, usually when they reach a chord tone on a beat.', 'Vary the length of each run: a short turn, then a longer run, then a short one.'],
        listen: 'the waves in the line.',
        example: { chords: 'Gm7 | C7 | Fmaj7 | Fmaj7', start: 'D5', gen: { ...PLAIN, shape: 'mixed', turnMin: 2, turnMax: 5 }, seed: 8 },
        checks: [['turns', [2, 6, 5]], ['minNotes', 20]],
        practice: ['Generator: try Turn after 2–3, then 4–6: hear the difference.'],
      }),
      L({
        id: '7.2', title: 'Leaps', keySig: 'C', exercise: 'Dm7 | G7 | Cmaj7 | Cmaj7',
        goal: 'Use an occasional leap of a 6th or octave to a chord tone, then turn back.',
        text: ['A leap resets the register and starts a new idea. The rule of thumb: after a big leap, go back the other way by step.'],
        listen: 'how the leap "restarts" the line.',
        example: { chords: 'Dm7 | G7 | Cmaj7 | Cmaj7', start: 'F4', gen: { ...PLAIN, leaps: true, shape: 'mixed' }, seed: 2 },
        checks: [['leap']],
        practice: ['Leap up to the 7th or 9th of a chord, then descend the scale.'],
      }),
    ],
  },
  {
    id: 'u8', title: 'Rhythm & phrasing', lessons: [
      L({
        id: '8.1', title: 'Start on the "and"', keySig: 'Bb', exercise: 'Cm7 | F7 | Bbmaj7 | Bbmaj7',
        goal: 'Begin phrases on an off-beat and leave space between them.',
        text: ['Bebop phrases very often start on the "and" after a rest, and end on an off-beat too. Starting off the beat gives the line its forward push.', 'Leave real space: a phrase, a breath, the next phrase.'],
        listen: 'phrases entering after a short rest.',
        example: { chords: 'Cm7 | F7 | Bbmaj7 | Bbmaj7', notes: 'r G4 Bb4 D5 F5 Eb5 D5 C5 | B4 A4 C5 Eb5 G5 F5 r/q | r/q r D5 C5 Bb4 A4 G4 | F4 r r/q r/h' },
        checks: [['offStarts', 2], ['phrases', 2]],
        practice: ['Write two short phrases, each starting on an "and".', 'Generator: Breaks level 3.'],
      }),
      L({
        id: '8.2', title: 'Anticipations and triplet turns', keySig: 'C', exercise: 'Dm7 | G7 | Cmaj7 | Cmaj7',
        goal: 'Arrive an 8th early on a new chord, and decorate a target with a triplet turn.',
        text: ['An anticipation plays the next chord\'s note on the "and" before the change and ties it over: the line arrives early, which swings hard.', 'A triplet turn circles a note in the time of one beat: it\'s one of the most recognisable bebop ornaments.'],
        listen: 'the early arrival and the quick triplet.',
        example: { chords: 'Dm7 | G7 | Cmaj7 | Cmaj7', start: 'A4', gen: { ...PLAIN, rhythm: true, shape: 'mixed' }, seed: 11 },
        checks: [['anticipation'], ['triplet']],
        practice: ['Generator: Rhythm on, Durations 16th–quarter: listen, then write your own.'],
      }),
      L({
        id: '8.3', title: 'Doo-dat endings', keySig: 'C', exercise: 'Dm7 | G7 | Cmaj7 | Cmaj7',
        goal: 'End phrases with a "doo-dat": a drop of a 4th or more to a short chord tone, then a rest.',
        text: [
          'Bebop phrases very often finish with two notes that sound like the syllables "doo-dat" (the style was named after this sound: "be-bop"). The "doo" is the last note of the line; the "dat" drops a 4th, a 5th or more to a chord tone (usually the root, 5th or 3rd) and is played short and accented. Then silence.',
          'Over [[Dm7]], a line that reaches [[D]] can end [[D]] → [[A]] (down a 4th to the 5th). Over [[Cmaj7]], [[C]] → [[G]], or [[A]] → [[E]] (down to the 3rd).',
          'The "dat" can fall on a beat or on an "and"; on an "and" it sounds more pushed. Keep it short: it\'s the full stop at the end of the sentence, so the rest after it matters as much as the note.',
        ],
        listen: 'the clipped last note of each phrase and the space after it.',
        example: { chords: 'Dm7 | G7 | Cmaj7 | Cmaj7', notes: 'r F4 A4 C5 E5 D5 A4 r | r B4 D5 F5 Ab5 G5 F5 D5 | E5 D5 C5 G4 r/q r B4 | D5 E5 G5 B5 A5 E5 r/q' },
        checks: [['dooDat', 2], ['phrases', 2]],
        practice: ['Sing each phrase with the syllables, "…doo-DAT", before you write it.', 'Take a line you wrote in an earlier lesson and end each phrase with a doo-dat.', 'Generator: Breaks on, Doo-dat on: listen to where it puts them.', 'In the exercise\'s settings row, set Practice to 12 keys and press ▶.'],
      }),
    ],
  },
  {
    id: 'u9', title: 'Dominant colour', lessons: [
      L({
        id: '9.1', title: '♭9 on the V7', keySig: 'C', exercise: 'Dm7 | G7 | Cmaj7 | Cmaj7',
        goal: 'Use the ♭9 (or ♯9, ♭13) on the dominant and resolve it by step.',
        text: ['The V7 chord is where bebop adds spice: ♭9, ♯9 and ♭13. Over [[G7]] the ♭9 is [[A♭]]; it wants to fall a half step to [[G]], or resolve to the 5th of [[C]].', 'Keep the tension on the dominant and resolve it when the chord resolves.'],
        listen: 'the tension on G7 and its release on Cmaj7.',
        example: { chords: 'Dm7 | G7 | Cmaj7 | Cmaj7', notes: 'F4 A4 C5 E5 D5 C5 A4 C5 | B4 D5 F5 Ab5 G5 F5 D5 F5 | E5 C5 G4 E4 D4 E4 G4 B4 | C5/h r/h' },
        checks: [['tension'], ['guideChanges']],
        practice: ['Try ♭9, then ♯9, then ♭13 on [[G7]].', 'In the exercise\'s settings row, set Practice to 12 keys and press ▶: it goes round all 12 keys.'],
      }),
      L({
        id: '9.2', title: 'Minor ii–V–i', keySig: 'Eb', exercise: 'Dm7b5 | G7 | Cm7 | Cm7',
        goal: 'Play through iiø – V7 – i with the right colours.',
        text: ['In minor, the ii chord is half-diminished (ø) and the V7 naturally carries ♭9 and ♭13. Lines lean on the ♭5 of the ø chord and the ♭9 of the V.'],
        listen: 'the darker sound of the minor progression.',
        example: { chords: 'Dm7b5 | G7 | Cm7 | Cm7', start: 'F4', gen: { ...PLAIN, into: 'mix', chrom: 'med', shape: 'arpUp' }, seed: 2 },
        checks: [['guideChanges'], ['beatTones', 70]],
        practice: ['Write lines in 3 minor keys, then 12 keys mode.'],
      }),
    ],
  },
  {
    id: 'u10', title: 'Putting it together', lessons: [
      L({
        id: '10.1', title: 'ii–V–I in 12 keys', keySig: 'F', exercise: 'Gm7 | C7 | Fmaj7 | Fmaj7',
        goal: 'One line that uses everything: chord tones on beats, guide tones, approach or enclosure, and a breath.',
        text: ['Combine the tools: an arpeggio start, a scale with a chromatic passing note, an approach or enclosure into each change, and a rest to end the phrase.', 'Then make it yours in every key.'],
        listen: 'a complete bebop phrase.',
        example: { chords: 'Gm7 | C7 | Fmaj7 | Fmaj7', start: 'Bb4', gen: { breaks: true, breakLevel: 2, leaps: true, rhythm: true, durations: true, durMin: '16', durMax: 'q', into: 'mix', chrom: 'med', shape: 'arpUp' }, seed: 2 },
        checks: [['guideChanges'], ['beatTones', 70], ['approaches', 1], ['phrases', 1]],
        practice: ['In the exercise\'s settings row, set Practice to 12 keys and press ▶, then set it to Speed up.', 'Copy it to a Minus 1 track and record yourself.'],
      }),
      L({
        id: '10.2', title: 'A bebop blues', keySig: 'F', exercise: 'F7 | Bb7 | F7 | Cm7 F7 | Bb7 | Bb7 | F7 | Am7 D7',
        goal: 'Eight bars of blues with bebop language.',
        text: ['The bebop blues adds ii–Vs to the blues: [[Cm7]]–[[F7]] into [[B♭7]], [[Am7]]–[[D7]] back to the top. Treat each ii–V like the ones you\'ve practised.'],
        listen: 'how the ii–V vocabulary fits inside the blues.',
        example: { chords: 'F7 | Bb7 | F7 | Cm7 F7 | Bb7 | Bb7 | F7 | Am7 D7', start: 'A4', gen: { breaks: true, breakLevel: 2, leaps: true, rhythm: true, durations: true, durMin: '16', durMax: 'q', into: 'mix', chrom: 'med', shape: 'mixed' }, seed: 3 },
        checks: [['guideChanges'], ['beatTones', 65], ['enclosures', 1], ['phrases', 2]],
        practice: ['Loop it with the band; play it in B♭ and C too.'],
      }),
      L({
        id: '10.3', title: 'Record yourself', keySig: 'F', exercise: 'Gm7 | C7 | Fmaj7 | Fmaj7',
        goal: 'Improvise over a Minus 1 track, record it, listen back, and check yourself.',
        text: ['Make a Minus 1 track of a ii–V–I (Minus 1 tab → New track), calibrate ⏱ once, then record a few choruses.', 'Listen for: chord tones on the beats, arrivals at the changes, and space between phrases. Then write your best idea down here.'],
        listen: 'your own lines, honestly.',
        example: { chords: 'Gm7 | C7 | Fmaj7 | Fmaj7', start: 'D5', gen: { breaks: true, breakLevel: 3, leaps: true, rhythm: true, durations: true, durMin: '16', durMax: 'q', into: 'mix', chrom: 'med', shape: 'mixed' }, seed: 21 },
        checks: [['guideChanges'], ['minNotes', 12]],
        practice: ['Record, listen, write down the best 4 bars, check them here.'],
      }),
    ],
  },
];

// ---------------------------------------------------------------- names in the text

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const NAT = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ACC = { '♭': -1, b: -1, '♯': 1, '#': 1, '': 0 };
const keyRoot = (k) => ({ letter: k[0], pc: (NAT[k[0]] + ACC[k.slice(1, 2) || '']) % 12 + (NAT[k[0]] + ACC[k.slice(1, 2) || ''] < 0 ? 12 : 0) });

/**
 * Lesson text in the student's key: names written as [[B♭]] or [[Gm7]] are
 * moved from the lesson's key to `toKey`, keeping proper spelling.
 */
export function inKeyText(text, fromKey, toKey) {
  return text.replace(/\[\[([^\]]+)\]\]/g, (_, name) => {
    if (!toKey || toKey === 'own' || toKey === fromKey) return name;
    const m = name.match(/^([A-G])(♭|♯|b|#)?(.*)$/);
    if (!m) return name;
    const a = keyRoot(fromKey);
    const b = keyRoot(toKey);
    const steps = (LETTERS.indexOf(b.letter) - LETTERS.indexOf(a.letter) + 7) % 7;
    const semis = (b.pc - a.pc + 12) % 12;
    const letter = LETTERS[(LETTERS.indexOf(m[1]) + steps) % 7];
    let alter = ((NAT[m[1]] + ACC[m[2] || ''] + semis - NAT[letter]) % 12 + 12) % 12;
    if (alter > 6) alter -= 12;
    const acc = { '-2': '𝄫', '-1': '♭', 0: '', 1: '♯', 2: '𝄪' }[alter];
    return `${letter}${acc === undefined ? '' : acc}${m[3]}`;
  });
}

export const LESSONS = UNITS.flatMap((u) => u.lessons.map((l) => ({ ...l, unit: u })));

/**
 * A generated bebop line over `chords` ("Gm7 | C7 | Fmaj7 | Fmaj7"),
 * starting on `start` ("D5"), as measures. Used by the chat assistant.
 */
export function generatedMeasures({ chords, key, start, gen, seed }) {
  return example({ id: 'gen', keySig: key }, { chords, start, gen: gen || {}, seed: seed || 1 }).measures;
}

export function exampleFor(lesson) {
  const p = example(lesson, lesson.example);
  return p;
}

/** A fresh exercise lick for a lesson. */
export function exerciseFor(lesson, id) {
  return {
    id, title: `Exercise ${lesson.id}: ${lesson.title}`, category: 'study', group: `Lesson ${lesson.id}`, lesson: lesson.id,
    keySig: lesson.keySig, tempo: 140, instrument: 'piano', style: 'swing', chords: 'comp', bass: true, drums: true,
    countIn: false, loop: true, degrees: true, analyse: true, measures: barsOf(lesson.exercise),
    text: lesson.goal,
  };
}

/** A playable phrase from chord and note specs (used by the Theory tab). */
export function phraseFrom(id, chords, notes, keySig = 'C') {
  const p = { id, title: '', keySig, tempo: 130, instrument: 'piano', style: 'swing', chords: 'comp', bass: true, drums: true, loop: false, degrees: true, measures: barsOf(chords) };
  line(notes).forEach((bar, k) => { if (p.measures[k]) p.measures[k].notes = bar; });
  return p;
}

export const chordNames = (lesson) => lesson.exercise.split('|').map((b) => b.trim().split(/\s+/).filter((c) => c !== '-').map((c) => chordText(ch(c))).join(' ')).join(' | ');
export { midi };
