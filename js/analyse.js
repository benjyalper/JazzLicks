// "Analyse": what each note of a line is doing (chord tone on the beat,
// chromatic approach, enclosure, tension …), a short scorecard, and the
// "What next?" coach that shows ways to continue a line into the next chord.
import { STEPS, MEASURE_TICKS, noteTicks, midi, chordDegree, rootPc, spellMidi, isFlatKey } from './music.js';
import { chordList } from './backing.js';

export const ROLES = {
  target: { label: 'Chord tone on the beat', color: '#2b8a3e' },
  chord: { label: 'Chord tone off the beat', color: '#74b886' },
  approach: { label: 'Chromatic approach', color: '#e67700' },
  enclosure: { label: 'Enclosure', color: '#d6336c' },
  passing: { label: 'Passing note', color: '#868e96' },
  tension: { label: 'Tension / colour note', color: '#7048e8' },
};

const EIGHTH = 12;
const BEAT = 24;
const GUIDE = new Set(['3', '♭3', '7', '♭7']);

// Chord scales (semitones above the root).
const SCALES = {
  maj7: { name: 'Ionian', steps: [0, 2, 4, 5, 7, 9, 11] },
  m7: { name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10] },
  7: { name: 'Mixolydian', steps: [0, 2, 4, 5, 7, 9, 10] },
  m7b5: { name: 'Locrian', steps: [0, 1, 3, 5, 6, 8, 10] },
};
const scaleOf = (chord) => SCALES[chord.quality] || SCALES[7];

const pc = (m) => ((m % 12) + 12) % 12;
const chordAtFn = (list) => (t) => {
  let c = null;
  for (const x of list) if (x.tick <= t) c = x.chord;
  return c;
};
const deg = (m, chord) => chordDegree({ step: 'C', alter: m - 60, oct: 4 }, chord); // degree of a midi number

// Every attacked note in time order (tied notes merged into one long note).
function attacks(phrase) {
  const out = [];
  let tiedFrom = null;
  phrase.measures.forEach((ms, m) => {
    let t = 0;
    ms.notes.forEach((n, i) => {
      const len = noteTicks(n);
      const abs = m * MEASURE_TICKS + t;
      if (!n.rest && !n.hold) {
        const mm = midi(n);
        if (tiedFrom && tiedFrom.midi === mm) {
          tiedFrom.len += len;
          tiedFrom.members.push(`${m}:${i}`);
          tiedFrom.last = { m, i };
        } else {
          out.push({ m, i, n, tick: abs, len, midi: mm, members: [`${m}:${i}`], last: { m, i } });
        }
        tiedFrom = n.tie ? out[out.length - 1] : null;
      } else {
        tiedFrom = null;
      }
      t += len;
    });
  });
  return out;
}

/**
 * Analyse a phrase. Returns { roles: Map("m:i" → role), anticipations: Set("m:i"), stats }.
 */
export function analysePhrase(phrase) {
  const list = chordList(phrase);
  const chordAt = chordAtFn(list);
  const A = attacks(phrase);
  const role = new Array(A.length).fill(null);
  const info = A.map((a) => {
    const chord = chordAt(a.tick);
    const d = chord ? deg(a.midi, chord) : null;
    return { chord, d, onBeat: a.tick % BEAT === 0 };
  });
  const contiguous = (k) => k + 1 < A.length && A[k + 1].tick - (A[k].tick + A[k].len) <= 0;
  const isChordTone = (k) => info[k].d && info[k].d.chordTone;

  // Enclosures: two notes on either side of the chord tone that follows.
  for (let k = 0; k + 2 < A.length; k++) {
    if (!contiguous(k) || !contiguous(k + 1) || !isChordTone(k + 2)) continue;
    const c = A[k + 2].midi;
    const x = A[k].midi - c;
    const y = A[k + 1].midi - c;
    if (x && y && Math.sign(x) !== Math.sign(y) && Math.abs(x) <= 2 && Math.abs(y) <= 2 && (!isChordTone(k) || !isChordTone(k + 1))) {
      role[k] = 'enclosure';
      role[k + 1] = 'enclosure';
    }
  }
  for (let k = 0; k < A.length; k++) {
    if (role[k] || !info[k].chord) continue;
    if (isChordTone(k)) { role[k] = info[k].onBeat ? 'target' : 'chord'; continue; }
    const next = contiguous(k) ? k + 1 : -1;
    const prev = k > 0 && A[k].tick - (A[k - 1].tick + A[k - 1].len) <= 0 ? k - 1 : -1;
    if (next >= 0 && isChordTone(next) && Math.abs(A[next].midi - A[k].midi) === 1) role[k] = 'approach';
    else if (next >= 0 && prev >= 0 && Math.abs(A[next].midi - A[k].midi) <= 2 && Math.abs(A[k].midi - A[prev].midi) <= 2
      && Math.sign(A[next].midi - A[k].midi) === Math.sign(A[k].midi - A[prev].midi) && !info[k].onBeat) role[k] = 'passing';
    else role[k] = 'tension';
  }

  // Anticipations: a chord tone of the NEW chord struck up to an 8th before
  // the change and still sounding when it arrives.
  const changes = list.filter((c) => c.tick > 0);
  const anticipations = new Set();
  for (let k = 0; k < A.length; k++) {
    const a = A[k];
    const ch = changes.find((c) => a.tick < c.tick && a.tick >= c.tick - EIGHTH && a.tick + a.len > c.tick);
    if (ch && deg(a.midi, ch.chord).chordTone) {
      anticipations.add(a.members[0]);
      role[k] = 'target';
    }
  }

  // Guide tones: does a 3rd or 7th of the new chord arrive by step?
  let gtTotal = 0;
  let gtOk = 0;
  for (const ch of changes) {
    const q = A.findIndex((a) => a.tick + a.len > ch.tick && a.tick >= ch.tick - EIGHTH && a.tick <= ch.tick + BEAT);
    if (q <= 0) continue;
    gtTotal++;
    if (GUIDE.has(deg(A[q].midi, ch.chord).label) && Math.abs(A[q].midi - A[q - 1].midi) <= 2) gtOk++;
  }

  // Scorecard numbers.
  let beatNotes = 0;
  let beatTones = 0;
  const tensions = {};
  A.forEach((a, k) => {
    if (!info[k].chord) return;
    if (info[k].onBeat) { beatNotes++; if (isChordTone(k)) beatTones++; }
    if (role[k] === 'tension' && info[k].chord.quality === '7') tensions[info[k].d.label] = (tensions[info[k].d.label] || 0) + 1;
  });
  const count = (r) => role.filter((x) => x === r).length;
  // Phrase starts: first note, or a note after at least an 8th of silence.
  let starts = 0;
  let offStarts = 0;
  A.forEach((a, k) => {
    if (k === 0 || a.tick - (A[k - 1].tick + A[k - 1].len) >= EIGHTH) { starts++; if (a.tick % BEAT !== 0) offStarts++; }
  });

  const roles = new Map();
  A.forEach((a, k) => { if (role[k]) a.members.forEach((key) => roles.set(key, role[k])); });
  return {
    roles,
    anticipations,
    stats: {
      notes: A.length,
      beatPct: beatNotes ? Math.round((beatTones / beatNotes) * 100) : null,
      approaches: count('approach'),
      enclosures: Math.round(count('enclosure') / 2),
      guide: { ok: gtOk, total: gtTotal },
      anticipations: anticipations.size,
      tensions,
      starts,
      offStarts,
    },
  };
}

// ---------------------------------------------------------------- spelling

const LETTER_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// Spell a midi number with a given letter (e.g. 63 as D♯ or E♭).
function withLetter(m, letter) {
  for (const oct of [Math.floor(m / 12) - 2, Math.floor(m / 12) - 1, Math.floor(m / 12)]) {
    const alter = m - ((oct + 1) * 12 + LETTER_PC[letter]);
    if (Math.abs(alter) <= 1) return { step: letter, alter, oct };
  }
  return null;
}

// Generic scale degree (0–6) for each semitone above a chord root.
function generic(semis, chord) {
  const map = { 0: 0, 1: 1, 2: 1, 3: 2, 4: 2, 5: 3, 6: chord.quality === 'm7b5' ? 4 : 3, 7: 4, 8: 5, 9: 5, 10: 6, 11: 6 };
  return map[semis];
}

// A chord-scale tone spelled from the chord's root (G Dorian: B♭, not A♯).
function spellInChord(m, chord, keySig) {
  const rootLetter = chord.root[0];
  const letter = STEPS[(STEPS.indexOf(rootLetter) + generic(pc(m - rootPc(chord.root)), chord)) % 7];
  return withLetter(m, letter) || spellMidi(m, isFlatKey(keySig));
}

// A chromatic neighbour spelled against its target (D♯ below E, F above E).
function spellNeighbour(m, target) {
  const i = STEPS.indexOf(target.step);
  const letter = STEPS[(i + (m < midi(target) ? 6 : 1)) % 7];
  return withLetter(m, letter) || spellMidi(m, m > midi(target));
}

export const noteName = (n) => `${n.step}${n.alter === -1 ? '♭' : n.alter === 1 ? '♯' : n.alter === -2 ? '𝄫' : n.alter === 2 ? '𝄪' : ''}`;

// ---------------------------------------------------------------- coach

const LOW = 55; // G3
const HIGH = 96; // C7

/** Next tone of the chord's scale above (dir 1) or below (dir −1) `m`. */
function scaleStep(m, chord, dir) {
  const steps = scaleOf(chord).steps;
  const root = rootPc(chord.root);
  for (let x = m + dir; Math.abs(x - m) <= 3; x += dir) {
    if (steps.includes(pc(x - root))) return x;
  }
  return m + 2 * dir;
}

function slotName(tick) {
  const bar = Math.floor(tick / MEASURE_TICKS) + 1;
  const inBar = tick % MEASURE_TICKS;
  const beat = Math.floor(inBar / BEAT) + 1;
  const and = inBar % BEAT >= EIGHTH ? '-and' : '';
  return `bar ${bar}, beat ${beat}${and}`;
}

/**
 * Ways to continue a line from the selected note into the next chord.
 * Returns null when there is nothing useful to say.
 */
export function coach(phrase, m, i) {
  const list = chordList(phrase);
  if (!list.length) return null;
  const chordAt = chordAtFn(list);
  const A = attacks(phrase);
  const k = A.findIndex((a) => a.members.includes(`${m}:${i}`));
  if (k < 0) return null;
  const a = A[k];
  const cur = chordAt(a.tick);
  if (!cur) return null;
  const end = a.tick + a.len;
  const total = phrase.measures.length * MEASURE_TICKS;

  // The next chord change at or after the end of this note.
  let next = list.find((c) => c.tick >= end && c.tick > a.tick);
  let changeTick = next ? next.tick : null;
  if (!next && phrase.loop) { next = list[0]; changeTick = total + list[0].tick; }
  // Same chord again counts as no change.
  if (next && next.chord.root === cur.root && next.chord.quality === cur.quality) next = null;
  const key = phrase.keySig;
  const flatsKey = isFlatKey(key);
  const spellCur = (x) => spellInChord(x, cur, key);
  const here = deg(a.midi, cur);
  const prevMidi = k > 0 ? A[k - 1].midi : null;
  const dir = prevMidi !== null && prevMidi < a.midi ? 1 : -1; // keep going the way the line moves
  const out = {
    note: { name: noteName(a.n), degree: here.label, chord: cur, slot: slotName(a.tick) },
    scaleName: `${noteName(spellInChord(rootPc(cur.root) + 60, cur, key))} ${scaleOf(cur).name}`,
    dir,
    insertAfter: a.last,
    options: [],
  };
  if (!next) {
    out.noChange = true;
    return out;
  }
  const slots = Math.floor((changeTick - end) / EIGHTH);
  out.next = { chord: next.chord, slots, slot: slotName(changeTick) };

  const inRange = (xs) => xs.every((x) => x >= LOW && x <= HIGH);
  const describe = (land) => {
    const d = deg(land, next.chord);
    return { degree: d.label, strong: d.chordTone, guide: GUIDE.has(d.label) };
  };
  const nameNext = (x) => noteName(spellInChord(x, next.chord, key));
  const mk = (title, why, mids, spellers, land) => ({
    title,
    why,
    notes: mids.map((x, j) => ({ midi: x, ...spellers[j](x) })),
    land: { midi: land, ...spellInChord(land, next.chord, key), ...describe(land) },
  });
  const pathFor = (d) => {
    const p = [a.midi];
    for (let s = 0; s < slots + 3; s++) p.push(scaleStep(p[p.length - 1], cur, d));
    return p;
  };

  // 1–2. Scale runs, first the way the line is moving, then the other way:
  // where does a plain run land, and can one chromatic passing note fix it?
  for (const d of [dir, -dir]) {
    const path = pathFor(d);
    const run = path.slice(1, slots + 1);
    const landRun = path[slots + 1];
    const plain = describe(landRun);
    if (!inRange([...run, landRun])) continue;
    const way = d < 0 ? 'down' : 'up';
    out.options.push(mk(
      `Keep going ${way} the ${out.scaleName} scale`,
      plain.strong
        ? `Lands on ${nameNext(landRun)}, the ${plain.degree} of the new chord, right on the beat. ${plain.guide ? 'A guide tone: a strong arrival.' : 'A chord tone: a solid arrival.'}`
        : `Lands on ${nameNext(landRun)}, the ${plain.degree} of the new chord: not a chord tone, so the arrival sounds weak.${slots >= 2 ? ' See the chromatic fix.' : ''}`,
      run, run.map(() => spellCur), landRun));
    if (plain.strong || slots < 2) continue;
    // Put the chromatic note in a whole-step gap, on an off-beat 8th (the bebop rule).
    for (let j = slots - 1; j >= 1; j--) {
      const gap = path[j + 1] - path[j];
      const slotTick = end + j * EIGHTH;
      if (Math.abs(gap) !== 2 || slotTick % BEAT === 0) continue;
      const chrom = path[j] + Math.sign(gap);
      const mids = [...path.slice(1, j + 1), chrom, ...path.slice(j + 1, slots)];
      const land = path[slots];
      if (!describe(land).strong || !inRange([...mids, land])) continue;
      const flat = d < 0 || flatsKey;
      const spellers = mids.map((x, idx) => (idx === j ? () => spellMidi(x, flat) : spellCur));
      out.options.push(mk(
        `Going ${way}: add one chromatic passing note`,
        `The extra ${noteName(spellMidi(chrom, flat))} between ${noteName(spellCur(path[j]))} and ${noteName(spellCur(path[j + 1]))} delays the run by an 8th, so ${nameNext(land)} (the ${describe(land).degree}) falls on the beat instead. That's when to use a chromatic: to put a chord tone on the beat.`,
        mids, spellers, land));
      break;
    }
  }
  const path = pathFor(dir);

  // Guide-tone targets of the next chord, nearest to where the line is heading.
  const near = path[Math.min(slots + 1, path.length - 1)];
  const targets = [];
  const nroot = rootPc(next.chord.root);
  for (let x = LOW + 2; x <= HIGH - 2; x++) {
    const d = deg(x, next.chord);
    if (GUIDE.has(d.label)) targets.push(x);
  }
  targets.sort((p, q) => Math.abs(p - near) - Math.abs(q - near));
  const target = targets[0];
  if (target !== undefined) {
    const tName = nameNext(target);
    const tDeg = deg(target, next.chord).label;
    const tNote = spellInChord(target, next.chord, key);
    // 3. Chromatic approach on the last 8th before the change.
    if (slots >= 1) {
      const lead = path.slice(1, slots);
      const from = lead.length ? lead[lead.length - 1] : a.midi;
      const appr = from > target ? target + 1 : target - 1;
      const mids = [...lead, appr];
      if (inRange([...mids, target])) {
        out.options.push(mk(
          `Chromatic approach into the ${tDeg} (${tName})`,
          `Run the scale, then step into ${tName} from a half step ${appr > target ? 'above' : 'below'} on the "and" just before the change, so the guide tone lands right on the beat.`,
          mids, [...lead.map(() => spellCur), () => spellNeighbour(appr, tNote)], target));
      }
    }
    // 4. Enclosure: above, below, then the target.
    if (slots >= 2) {
      const lead = path.slice(1, slots - 1);
      const above = scaleStep(target, next.chord, 1);
      const below = target - 1;
      const mids = [...lead, above, below];
      if (inRange([...mids, target])) {
        out.options.push(mk(
          `Enclose the ${tDeg} (${tName})`,
          `Circle the target: the scale note above (${nameNext(above)}), the half step below (${noteName(spellNeighbour(below, tNote))}), then ${tName} on the beat. A classic bebop way into a new chord.`,
          mids, [...lead.map(() => spellCur), () => spellInChord(above, next.chord, key), () => spellNeighbour(below, tNote)], target));
      }
    }
  }
  return out;
}
