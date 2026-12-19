// "Analyse": what each note of a line is doing (chord tone on the beat,
// chromatic approach, enclosure, tension …), a short scorecard, and the
// "What next?" coach that shows ways to continue a line into the next chord.
import { STEPS, MEASURE_TICKS, noteTicks, midi, chordDegree, rootPc, spellMidi, isFlatKey, chordText } from './music.js';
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
  // Real changes only: the same chord written again isn't a change.
  const changes = list.filter((c, k) => c.tick > 0 && k > 0
    && !(c.chord.root === list[k - 1].chord.root && c.chord.quality === list[k - 1].chord.quality));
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
  if ([0, 2, 4, 5, 7, 9, 11].includes(pc(m))) return spellMidi(m, false); // a plain C, F … stays plain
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

// Ways to get from `start` (on chord `cur`) to the next chord `next`, filling
// `slots` 8ths and then landing on the change. `dir` is the way the line is
// moving; `end` is the tick where the first of the slots starts.
function segment(start, dir, cur, next, slots, end, key, forceTarget = null) {
  const flatsKey = isFlatKey(key);
  const spellCur = (x) => spellInChord(x, cur, key);
  const inRange = (xs) => xs.every((x) => x >= LOW && x <= HIGH);
  const describe = (x) => {
    const d = deg(x, next);
    return { degree: d.label, strong: d.chordTone, guide: d.chordTone && GUIDE.has(d.label) };
  };
  const pathFor = (d) => {
    const p = [start];
    for (let s = 0; s < slots + 3; s++) p.push(scaleStep(p[p.length - 1], cur, d));
    return p;
  };
  const opt = (kind, d, mids, spellers, land, detail = {}) => ({
    kind, dir: d, mids, notes: mids.map((x, j) => ({ midi: x, ...spellers[j](x) })),
    land: { midi: land, ...spellInChord(land, next, key), ...describe(land) }, detail,
  });
  const opts = [];
  for (const d of [dir, -dir]) {
    const path = pathFor(d);
    const run = path.slice(1, slots + 1);
    const landRun = path[slots + 1];
    if (inRange([...run, landRun])) opts.push(opt('run', d, run, run.map(() => spellCur), landRun));
    if (describe(landRun).strong || slots < 2) continue;
    // One chromatic note in a whole-step gap, on an off-beat 8th (the bebop rule).
    for (let j = slots - 1; j >= 1; j--) {
      const gap = path[j + 1] - path[j];
      if (Math.abs(gap) !== 2 || (end + j * EIGHTH) % BEAT === 0) continue;
      const chrom = path[j] + Math.sign(gap);
      const mids = [...path.slice(1, j + 1), chrom, ...path.slice(j + 1, slots)];
      const land = path[slots];
      if (!describe(land).strong || !inRange([...mids, land])) continue;
      const flat = d < 0 || flatsKey;
      opts.push(opt('fix', d, mids, mids.map((x, idx) => (idx === j ? () => spellMidi(x, flat) : spellCur)), land,
        { chrom: noteName(spellMidi(chrom, flat)), between: [noteName(spellCur(path[j])), noteName(spellCur(path[j + 1]))] }));
      break;
    }
  }
  // Approach and enclosure into the 3rd or 7th nearest to where the line is heading.
  const path = pathFor(dir);
  const near = path[Math.min(slots + 1, path.length - 1)];
  const targets = [];
  for (let x = LOW + 2; x <= HIGH - 2; x++) {
    const d = deg(x, next);
    if (d.chordTone && GUIDE.has(d.label)) targets.push(x);
  }
  targets.sort((p, q) => Math.abs(p - near) - Math.abs(q - near));
  const target = forceTarget !== null ? forceTarget : targets[0];
  if (target !== undefined) {
    const tNote = spellInChord(target, next, key);
    if (slots >= 1) {
      const lead = path.slice(1, slots);
      const from = lead.length ? lead[lead.length - 1] : start;
      let appr = from > target ? target + 1 : target - 1;
      if (appr === from) appr = from > target ? target - 1 : target + 1; // don't repeat the note before
      const mids = [...lead, appr];
      if (inRange([...mids, target])) {
        opts.push(opt('approach', dir, mids, [...lead.map(() => spellCur), () => spellNeighbour(appr, tNote)], target, { side: appr > target ? 'above' : 'below' }));
      }
    }
    if (slots >= 2) {
      const lead = path.slice(1, slots - 1);
      const above = scaleStep(target, next, 1);
      const below = target - 1;
      const mids = [...lead, above, below];
      if (inRange([...mids, target])) {
        opts.push(opt('enclosure', dir, mids, [...lead.map(() => spellCur), () => spellInChord(above, next, key), () => spellNeighbour(below, tNote)], target,
          { above: noteName(spellInChord(above, next, key)), below: noteName(spellNeighbour(below, tNote)) }));
      }
    }
  }
  return opts;
}

// Biggest leap in a line, in semitones (smaller = smoother).
const leap = (from, mids, land) => {
  let prev = from;
  let max = 0;
  for (const x of [...mids, land]) { max = Math.max(max, Math.abs(x - prev)); prev = x; }
  return max;
};

export const LOOK_AHEAD = [
  { id: 'next', label: 'Next chord' },
  { id: 'two', label: '2 chords' },
  { id: 'res', label: 'To the resolution' },
  { id: 'all', label: 'Whole lick' },
];

// The chord changes after `fromTick`, merging repeats of the same chord.
function upcoming(list, cur, fromTick) {
  const out = [];
  let prev = cur;
  for (const c of list) {
    if (c.tick < fromTick) continue;
    if (c.chord.root === prev.root && c.chord.quality === prev.quality) continue;
    out.push(c);
    prev = c.chord;
  }
  return out;
}

// The changes ahead, treating the lick as a cycle: after the last bar comes
// bar 1 again. The wrap entry knows the lick's first note, if it starts on a
// chord tone, so a line can lead straight into it.
function cyclicChanges(list, cur, end, total, A) {
  const out = upcoming(list, cur, end);
  const first = list[0];
  const firstNote = A.find((x) => x.tick === first.tick);
  const fits = firstNote && deg(firstNote.midi, first.chord).chordTone ? firstNote.midi : null;
  out.push({ chord: first.chord, tick: total + first.tick, wrap: true, firstNote: fits });
  return out;
}

const slotOf = (c) => (c.wrap ? 'bar 1, beat 1 (looping back)' : slotName(c.tick));

// Where does the progression resolve? A maj7 chord, or a minor chord reached
// from its V7 (a fifth above). Returns how many changes to go through.
function resolutionCount(cur, changes) {
  let prev = cur;
  for (let k = 0; k < changes.length; k++) {
    const c = changes[k].chord;
    if (c.quality === 'maj7') return k + 1;
    if (c.quality === 'm7' && prev.quality === '7' && pc(rootPc(prev.root) - rootPc(c.root)) === 7) return k + 1;
    prev = c;
  }
  return changes.length;
}

const KIND_WORDS = { run: 'scale run', fix: 'scale run + chromatic', approach: 'chromatic approach', enclosure: 'enclosure' };

/**
 * Ways to continue a line from the selected note. `ahead` is one of
 * LOOK_AHEAD's ids. Returns null when there is nothing useful to say.
 */
export function coach(phrase, m, i, ahead = 'next') {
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
  const key = phrase.keySig;
  const here = deg(a.midi, cur);
  const prevMidi = k > 0 ? A[k - 1].midi : null;
  const dir = prevMidi !== null && prevMidi < a.midi ? 1 : -1;
  const scaleName = `${noteName(spellInChord(rootPc(cur.root) + 60, cur, key))} ${scaleOf(cur).name}`;
  const out = {
    note: { name: noteName(a.n), degree: here.label, chord: cur, slot: slotName(a.tick), tick: a.tick, end },
    scaleName, dir, insertAfter: a.last, options: [], ahead,
  };

  const changes = cyclicChanges(list, cur, end, total, A);

  // ---- Next chord: every way in, explained.
  if (ahead === 'next') {
    const next = changes[0];
    const slots = Math.floor((next.tick - end) / EIGHTH);
    out.next = { chord: next.chord, slots, slot: slotOf(next), wrap: !!next.wrap };
    const nameNext = (x) => noteName(spellInChord(x, next.chord, key));
    for (const o of segment(a.midi, dir, cur, next.chord, slots, end, key, next.wrap ? next.firstNote : null)) {
      const way = o.dir < 0 ? 'down' : 'up';
      const L = o.land;
      let title;
      let why;
      if (o.kind === 'run') {
        title = `Keep going ${way} the ${scaleName} scale`;
        why = L.strong
          ? `Lands on ${noteName(L)}, the ${L.degree} of the new chord, right on the beat. ${L.guide ? 'A guide tone: a strong arrival.' : 'A chord tone: a solid arrival.'}`
          : `Lands on ${noteName(L)}, the ${L.degree} of the new chord: not a chord tone, so the arrival sounds weak.${slots >= 2 ? ' See the chromatic fix.' : ''}`;
      } else if (o.kind === 'fix') {
        title = `Going ${way}: add one chromatic passing note`;
        why = `The extra ${o.detail.chrom} between ${o.detail.between[0]} and ${o.detail.between[1]} delays the run by an 8th, so ${noteName(L)} (the ${L.degree}) falls on the beat instead. That's when to use a chromatic: to put a chord tone on the beat.`;
      } else if (o.kind === 'approach') {
        title = `Chromatic approach into the ${L.degree} (${nameNext(L.midi)})`;
        why = `Run the scale, then step into ${noteName(L)} from a half step ${o.detail.side} on the "and" just before the change, so the guide tone lands right on the beat.`;
      } else {
        title = `Enclose the ${L.degree} (${nameNext(L.midi)})`;
        why = `Circle the target: the scale note above (${o.detail.above}), the half step below (${o.detail.below}), then ${noteName(L)} on the beat. A classic bebop way into a new chord.`;
      }
      if (next.wrap && next.firstNote !== null && L.midi === next.firstNote) why += ' It leads straight into the first note of the lick.';
      out.options.push({ title, why, notes: o.notes, land: L, wrap: !!next.wrap, kind: o.kind });
    }
    return out;
  }

  // ---- Further ahead: whole lines through several changes.
  const count = ahead === 'two' ? Math.min(2, changes.length) : ahead === 'res' ? resolutionCount(cur, changes) : changes.length;
  const route = changes.slice(0, count);
  out.route = route.map((c) => ({ chord: c.chord, slot: slotOf(c), wrap: !!c.wrap }));
  out.resolution = ahead === 'res';

  const RECIPES = [
    {
      title: 'Guide tones all the way',
      kind: 'guide',
      intro: 'Lands on a 3rd or 7th at every change, the smoothest way the line allows.',
      pick: (os, from) => best(os.filter((o) => o.land.guide), from, ['fix', 'run', 'approach', 'enclosure'])
        || best(os.filter((o) => o.land.strong), from, ['fix', 'run', 'approach', 'enclosure']),
    },
    {
      title: 'Scale runs, chromatic only where needed',
      kind: 'scale',
      intro: 'Stays in each chord\'s scale and adds a chromatic passing note only when a landing would otherwise be weak.',
      pick: (os, from) => best(os.filter((o) => (o.kind === 'run' || o.kind === 'fix') && o.land.strong), from, ['run', 'fix'])
        || best(os.filter((o) => o.land.strong), from, ['approach', 'enclosure']),
    },
    {
      title: 'Enclose every change',
      kind: 'enclosure',
      intro: 'Circles the 3rd or 7th of each new chord (above, half step below, then the target).',
      pick: (os, from) => best(os, from, ['enclosure']) || best(os.filter((o) => o.land.strong), from, ['approach', 'fix', 'run']),
    },
  ];
  // The option of the preferred kinds with the smallest leap.
  function best(os, from, kinds) {
    const c = os.filter((o) => kinds.includes(o.kind));
    if (!c.length) return null;
    c.sort((p, q) => kinds.indexOf(p.kind) - kinds.indexOf(q.kind) || leap(from, p.mids, p.land.midi) - leap(from, q.mids, q.land.midi));
    return c[0];
  }

  const seen = new Set();
  for (const r of RECIPES) {
    let pos = a.midi;
    let d = dir;
    let chord = cur;
    let t = end;
    const notes = [];
    const steps = [];
    let ok = true;
    route.forEach((c, idx) => {
      if (!ok) return;
      const slots = Math.max(0, Math.floor((c.tick - t) / EIGHTH));
      const os = segment(pos, d, chord, c.chord, slots, t, key, c.wrap ? c.firstNote : null);
      const o = r.pick(os, pos) || best(os.filter((x) => x.land.strong), pos, ['run', 'fix', 'approach', 'enclosure']) || os[0];
      if (!o) { ok = false; return; }
      notes.push(...o.notes);
      const last = idx === route.length - 1;
      if (!last) notes.push(o.land);
      steps.push(`${noteName(o.land)} (${o.land.degree} of ${chordText(c.chord)}${c.wrap ? ', back at bar 1' : ''}) by ${KIND_WORDS[o.kind]}`);
      d = o.land.midi >= (o.mids.length ? o.mids[o.mids.length - 1] : pos) ? 1 : -1;
      if (o.land.midi > 79) d = -1; // above G5: turn down
      else if (o.land.midi < 62) d = 1; // below D4: turn up
      pos = o.land.midi;
      chord = c.chord;
      t = c.tick + EIGHTH; // the landing note takes an 8th
      if (last) out.options.push({ title: r.title, why: r.intro, steps, notes, land: o.land, wrap: !!c.wrap, kind: r.kind });
    });
    // Drop a line identical to one already shown.
    const opt = out.options[out.options.length - 1];
    if (ok && opt && opt.title === r.title) {
      const sig = [...opt.notes, opt.land].map((n) => n.midi).join(',');
      if (seen.has(sig)) out.options.pop();
      else seen.add(sig);
    }
  }
  return out;
}

// ---------------------------------------------------------------- bebop line generator

export const GEN_DEFAULTS = {
  shape: 'arpUp', turnMin: 2, turnMax: 5, atTargets: true, chrom: 'med', into: 'mix',
  breaks: true, breakLevel: 2, dooDat: false, leaps: true, rhythm: true,
  durations: true, durMin: '16', durMax: 'q',
};
// Breaks per level: chance at each spot, longest rest (8ths), notes before another break.
const BREAKS = {
  1: { p: 0.1, max: 2, gap: 7 },
  2: { p: 0.2, max: 3, gap: 5 },
  3: { p: 0.3, max: 4, gap: 4 },
  4: { p: 0.45, max: 6, gap: 2 },
};
// Note lengths, shortest to longest, with how often bebop lines use each.
export const DUR_STEPS = [
  { id: '16', label: '16th', slots: 0.5, weight: 1.4 },
  { id: '8', label: '8th', slots: 1, weight: 6 },
  { id: 'q', label: 'Quarter', slots: 2, weight: 1.8 },
  { id: 'qd', label: 'Dotted quarter', slots: 3, weight: 0.7 },
  { id: 'h', label: 'Half', slots: 4, weight: 0.5 },
];
const CHROM_P = { low: 0.15, med: 0.35, high: 0.6 };
export const TICKS = (n) => ({ 16: 6, 8: 12, q: 24, h: 48 }[n.dur] || 12) * (n.trip ? 2 / 3 : 1) * (n.dots ? 1.5 : 1);

// Small seeded random generator, so "New line" gives a fresh but repeatable line.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Chord tones (plus the 9th) as an arpeggio to climb or fall through.
function arpStep(m, chord, dir) {
  const iv = { maj7: [0, 2, 4, 7, 11], m7: [0, 2, 3, 7, 10], m7b5: [0, 3, 6, 10], 7: [0, 2, 4, 7, 10] }[chord.quality] || [0, 4, 7, 10];
  const root = rootPc(chord.root);
  for (let x = m + dir; Math.abs(x - m) <= 5; x += dir) {
    if (iv.includes(pc(x - root)) && Math.abs(x - m) >= 3) return x; // a skip, not a step
  }
  return scaleStep(m, chord, dir);
}

// A chord tone a 6th to an octave away: a stylistic leap.
function leapFrom(m, chord, dir) {
  const iv = { maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], m7b5: [0, 3, 6, 10], 7: [0, 4, 7, 10] }[chord.quality] || [0, 4, 7, 10];
  const root = rootPc(chord.root);
  for (let d = 8; d <= 12; d++) {
    const x = m + dir * d;
    if (x >= LOW + 3 && x <= HIGH - 5 && iv.includes(pc(x - root))) return x;
  }
  return null;
}

// The "dat" of a doo-dat ending: a root, 5th or 3rd a 4th to a 6th below.
function datBelow(m, chord) {
  const root = rootPc(chord.root);
  const third = ['m7', 'm7b5'].includes(chord.quality) ? 3 : 4;
  const fifth = chord.quality === 'm7b5' ? 6 : 7;
  for (const d of [5, 7, 6, 8, 9, 4]) {
    const x = m - d;
    if (x >= LOW && [0, third, fifth].includes(pc(x - root))) return x;
  }
  return null;
}

/**
 * Write a bebop-style line from the selected note through the coming changes
 * (how far: `ahead`, as in the coach). Settings: see GEN_DEFAULTS.
 * Notes carry `dur` ('8', '16', 'q'), `trip` (triplet 8th), `tie`, or are
 * rests (`rest: true`). Returns { notes, land, steps } like a coach option.
 */
export function generateLine(phrase, m, i, ahead, settings, seed) {
  const S = { ...GEN_DEFAULTS, ...settings };
  const turnMin = Math.max(2, Math.min(S.turnMin, S.turnMax));
  const turnMax = Math.max(turnMin, S.turnMax);
  const rand = rng(seed);
  const list = chordList(phrase);
  if (!list.length) return null;
  const chordAt = chordAtFn(list);
  const A = attacks(phrase);
  const k = A.findIndex((a) => a.members.includes(`${m}:${i}`));
  if (k < 0) return null;
  const a = A[k];
  const cur0 = chordAt(a.tick);
  if (!cur0) return null;
  const end = a.tick + a.len;
  const total = phrase.measures.length * MEASURE_TICKS;
  const changes = cyclicChanges(list, cur0, end, total, A);
  const count = ahead === 'next' ? 1 : ahead === 'two' ? Math.min(2, changes.length) : ahead === 'res' ? resolutionCount(cur0, changes) : changes.length;
  const route = changes.slice(0, count);
  const key = phrase.keySig;

  let pos = a.midi;
  let dir = k > 0 && A[k - 1].midi < a.midi ? 1 : -1;
  const newRun = () => turnMin + Math.floor(rand() * (turnMax - turnMin + 1));
  let left = newRun(); // notes until the next turn
  let runArp = rand() < 0.5; // in "mixed", each run picks arpeggio or scale
  let chord = cur0;
  let t = end;
  let sinceBreak = 0;
  let afterBreak = false;
  const notes = [];
  const steps = [];
  const isArpDir = (d) => (S.shape === 'arpUp' ? d > 0 : S.shape === 'scaleUp' ? d < 0 : runArp);
  const note = (x, tag, extra = {}) => {
    const n = { midi: x, ...spellInChord(x, chord, key), tag, dur: '8', ...extra };
    if (tag === 'chrom') Object.assign(n, spellMidi(x, dir < 0 || isFlatKey(key)));
    notes.push(n);
    sinceBreak++;
    return n;
  };
  const rest = (dur) => notes.push({ rest: true, dur, tag: 'rest' });

  for (let r = 0; r < route.length; r++) {
    const next = route[r];
    const slots = Math.max(0, Math.floor((next.tick - t) / EIGHTH));
    // How to go into the change.
    let into = S.into === 'mix' ? ['approach', 'enclosure', 'plain'][Math.floor(rand() * 3)] : S.into;
    if (into === 'enclosure' && slots < 3) into = slots >= 2 ? 'approach' : 'plain';
    if (into === 'approach' && slots < 2) into = 'plain';
    const tail = into === 'enclosure' ? 2 : into === 'approach' ? 1 : 0;
    // Anticipation: land an 8th early, on the "and" before the change, tied over.
    const antic = S.rhythm && into !== 'enclosure' && slots - tail >= 3 && rand() < 0.3;
    const freeEnd = t + (slots - tail - (antic ? 1 : 0)) * EIGHTH;
    const goal = next.wrap && next.firstNote !== null ? next.firstNote : null;
    let passed = false; // once the line has stepped past the goal, let it come back on its own

    // The next pitch of the line at tick `at`: runs that turn after
    // turnMin–turnMax notes (or at a target), arpeggio one way and scale the
    // other, chromatic passing notes on off-beats, the odd stylistic leap.
    const nextPitch = (at) => {
      const remaining = (freeEnd - at) / EIGHTH;
      let turned = false;
      if (left <= 0 || pos > 84 || pos < 60) {
        dir = pos > 84 ? -1 : pos < 60 ? 1 : -dir;
        left = newRun();
        runArp = rand() < 0.5;
        turned = true;
      }
      if (goal !== null && !passed && (remaining <= 3 || Math.abs(goal - pos) > remaining * 3)) dir = Math.sign(goal - pos) || dir;
      // A leap to a chord tone a 6th–octave away (at a turn, or to restart after a break),
      // then the line answers it by turning back.
      if (S.leaps && (turned || afterBreak) && remaining >= 4 && goal === null && rand() < 0.35) {
        const x = leapFrom(pos, chord, dir);
        if (x !== null) {
          pos = x;
          dir = -dir;
          left = newRun();
          afterBreak = false;
          return { x, tag: 'leap' };
        }
      }
      afterBreak = false;
      let x;
      let tag;
      if (isArpDir(dir)) {
        x = arpStep(pos, chord, dir);
        tag = 'arp';
      } else {
        x = scaleStep(pos, chord, dir);
        tag = 'scale';
        if (Math.abs(x - pos) === 2 && at % BEAT !== 0 && rand() < CHROM_P[S.chrom]) { x = pos + dir; tag = 'chrom'; }
      }
      if (x < LOW || x > HIGH) { dir = -dir; x = scaleStep(pos, chord, dir); tag = 'scale'; }
      if (goal !== null && x === goal) { x = scaleStep(goal, chord, dir); tag = 'scale'; passed = true; } // save it for the landing
      pos = x;
      left--;
      if (S.atTargets && at % BEAT === 0 && deg(x, chord).chordTone && left <= turnMax - turnMin && rand() < 0.5) left = 0;
      return { x, tag };
    };

    // Free part, in rhythm cells on the 8th grid.
    const BR = BREAKS[S.breakLevel] || BREAKS[2];
    const iMin = DUR_STEPS.findIndex((d) => d.id === S.durMin);
    const iMax = DUR_STEPS.findIndex((d) => d.id === S.durMax);
    const allowed = S.durations
      ? DUR_STEPS.slice(Math.max(0, Math.min(iMin, iMax)), Math.max(iMin, iMax, 0) + 1)
      : DUR_STEPS.filter((d) => d.id === '8');
    // A chord tone near the line, for notes that are held.
    const onChordTone = (p) => {
      if (deg(p.x, chord).chordTone) return p;
      const y = arpStep(p.x, chord, dir);
      if (y >= LOW && y <= HIGH && deg(y, chord).chordTone) { pos = y; return { x: y, tag: 'arp' }; }
      return p;
    };
    let ct = t;
    while (ct < freeEnd) {
      const remain = (freeEnd - ct) / EIGHTH;
      const onBeat = ct % BEAT === 0;
      // A break: a rest that ends the phrase; the next one usually comes in on an "and".
      if (S.breaks && sinceBreak >= BR.gap && remain >= 3 && rand() < BR.p) {
        // Doo-dat: end the phrase with a short chord tone a 4th to a 6th
        // below the last note, then the rest.
        const last = notes[notes.length - 1];
        if (S.dooDat && remain >= 4 && last && !last.rest && !last.trip && rand() < 0.85) {
          const x = datBelow(pos, chord);
          if (x !== null) {
            note(x, 'dat');
            pos = x;
            dir = 1; // the next phrase tends to come back up
            ct += EIGHTH;
          }
        }
        const remain2 = (freeEnd - ct) / EIGHTH;
        let len = 1 + Math.floor(rand() * Math.max(1, Math.min(BR.max, remain2 - 2)));
        if ((ct + len * EIGHTH) % BEAT === 0 && rand() < 0.7) len += len < remain2 - 2 ? 1 : -1;
        len = Math.max(1, len);
        // Write the rests the way they're read: quarter rests on the beats, 8ths otherwise.
        for (let at = ct, n = len; n > 0;) {
          if (at % BEAT === 0 && n >= 2) { rest('q'); at += BEAT; n -= 2; } else { rest('8'); at += EIGHTH; n -= 1; }
        }
        ct += len * EIGHTH;
        sinceBreak = 0;
        afterBreak = true;
        continue;
      }
      // Triplet turn on a beat (Rhythm): three notes in the time of two 8ths.
      if (S.rhythm && onBeat && remain >= 2 && rand() < 0.14) {
        for (let j = 0; j < 3; j++) { const p = nextPitch(ct + j * 8); note(p.x, p.tag, { trip: true }); }
        ct += BEAT;
        continue;
      }
      // Pick a note length from the allowed range, the way bebop uses them:
      // quarters, dotted quarters and halves sit on chord tones, longer ones on
      // strong beats; 16ths come in quick pairs; 8ths carry the line.
      const options = allowed.filter((d) => {
        if (d.slots > remain) return false;
        if (d.id === 'qd') return onBeat;
        if (d.id === 'h') return ct % (2 * BEAT) === 0;
        return true;
      }).map((d) => ({ d, w: d.weight * (d.id === 'q' && !onBeat ? 0.5 : 1) * (d.id === '16' && onBeat ? 0.5 : 1) }));
      if (!options.length) {
        // Nothing in the range fits the space left (e.g. only halves allowed): fill with an 8th.
        const p = nextPitch(ct); note(p.x, p.tag); ct += EIGHTH; continue;
      }
      let pick = rand() * options.reduce((x, o) => x + o.w, 0);
      const d = (options.find((o) => (pick -= o.w) <= 0) || options[options.length - 1]).d;
      if (d.id === '16') {
        let p = nextPitch(ct); note(p.x, p.tag, { dur: '16' });
        p = nextPitch(ct + 6); note(p.x, p.tag, { dur: '16' });
        ct += EIGHTH;
      } else if (d.id === '8') {
        const p = nextPitch(ct); note(p.x, p.tag); ct += EIGHTH;
      } else {
        const p = onChordTone(nextPitch(ct));
        const extra = d.id === 'q' ? { dur: 'q' } : d.id === 'qd' ? { dur: 'q', dots: 1 } : { dur: 'h' };
        note(p.x, p.tag, extra);
        ct += d.slots * EIGHTH;
        if (d.id === 'h' || d.id === 'qd') left = Math.min(left, 1); // a held note tends to end a run
      }
    }

    // Target: the next chord's 3rd or 7th nearest to the line (chord tones only).
    const cands = [];
    for (let x = LOW + 2; x <= HIGH - 2; x++) {
      const d = deg(x, next.chord);
      if (d.chordTone && GUIDE.has(d.label) && x !== pos) cands.push(x); // never land on the note just played
    }
    const aim = pos + dir * 2;
    cands.sort((p, q) => Math.abs(p - aim) - Math.abs(q - aim));
    // Looping back: lead into the lick's own first note when it's a chord tone.
    const target = next.wrap && next.firstNote !== null && next.firstNote !== pos ? next.firstNote : cands[0];
    const tNote = spellInChord(target, next.chord, key);
    if (into === 'approach') {
      let appr = pos > target ? target + 1 : target - 1;
      if (appr === pos) appr = pos > target ? target - 1 : target + 1;
      notes.push({ midi: appr, ...spellNeighbour(appr, tNote), tag: 'approach', dur: '8' });
    } else if (into === 'enclosure') {
      const up = scaleStep(target, next.chord, 1);
      const above = { midi: up, ...spellInChord(up, next.chord, key), tag: 'enclosure', dur: '8' };
      const below = { midi: target - 1, ...spellNeighbour(target - 1, tNote), tag: 'enclosure', dur: '8' };
      notes.push(...(above.midi === pos ? [below, above] : [above, below]));
    }
    const d = deg(target, next.chord);
    const land = { midi: target, ...tNote, tag: 'target', degree: d.label, strong: true, guide: true, dur: '8' };
    if (antic) notes.push({ ...land, tie: true, antic: true }); // struck early, held into the change
    steps.push(`${noteName(tNote)} (${d.label} of ${chordText(next.chord)}${next.wrap ? ', back at bar 1' : ''}) by ${into === 'plain' ? 'the line itself' : into}${antic ? ', anticipated' : ''}`);
    dir = target >= pos ? 1 : -1;
    pos = target;
    chord = next.chord;
    t = next.tick + EIGHTH;
    sinceBreak++;
    if (r < route.length - 1) notes.push(land);
    else return { notes, land, steps, route: route.map((c) => chordText(c.chord) + (c.wrap ? ' (bar 1)' : '')), wrap: !!next.wrap };
  }
  return null;
}

// ---------------------------------------------------------------- facts for the Study checks

/** Every note of a line with its chord, degree and position, plus the Analyse stats. */
export function lineFacts(phrase) {
  const list = chordList(phrase);
  const chordAt = chordAtFn(list);
  const A = attacks(phrase);
  const an = analysePhrase(phrase);
  const notes = A.map((a) => {
    const c = chordAt(a.tick);
    const d = c ? deg(a.midi, c) : null;
    return {
      ...a,
      chord: c,
      degree: d ? d.label : null,
      chordTone: !!(d && d.chordTone),
      onBeat: a.tick % BEAT === 0,
      inScale: c ? scaleOf(c).steps.includes(pc(a.midi - rootPc(c.root))) : false,
      role: an.roles.get(a.members[0]) || null,
    };
  });
  return { notes, stats: an.stats, changes: list.filter((c) => c.tick > 0), total: phrase.measures.length * MEASURE_TICKS };
}
