// The Theory tab: a reference for the harmony, scales and line-building that
// the rest of the app uses. Content, plus spelling helpers so chords and
// scales come out correctly in any key (B♭ in F, F♯ in D …).

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const NAT = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export const ROOTS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
export const rootLabel = (r) => r.replace('b', '♭').replace('#', '♯');

function rootInfo(root) {
  const step = root[0];
  const alter = root[1] === 'b' ? -1 : root[1] === '#' ? 1 : 0;
  return { step, alter, pc: (NAT[step] + alter + 12) % 12 };
}

/** The note `semis` above `root`, spelled with the letter `generic` steps up. */
export function spell(root, semis, generic, baseOct = 4) {
  const r = rootInfo(root);
  const rootMidi = (baseOct + 1) * 12 + r.pc - (r.pc >= 9 ? 12 : 0); // keep A, B♭, B low
  const m = rootMidi + semis;
  const letter = LETTERS[(LETTERS.indexOf(r.step) + generic) % 7];
  let oct = Math.floor((m - NAT[letter]) / 12) - 1;
  let alter = m - ((oct + 1) * 12 + NAT[letter]);
  if (alter > 6) { oct += 1; alter -= 12; }
  if (alter < -6) { oct -= 1; alter += 12; }
  return { step: letter, alter, oct, midi: m };
}
const ENHARMONIC = { Db: 'C#', Eb: 'D#', Gb: 'F#', Ab: 'G#', Bb: 'A#' };

/** The spelling of the root (e.g. G♭ or F♯) that writes these notes with the fewest accidentals. */
export function readableRoot(root, steps) {
  const other = ENHARMONIC[root];
  if (!other) return root;
  const cost = (r) => steps.reduce((sum, [semis, gen]) => {
    const a = Math.abs(spell(r, semis, gen).alter);
    return sum + (a === 2 ? 10 : a);
  }, 0);
  return cost(other) < cost(root) ? other : root;
}

export const noteLabel = (n) => `${n.step}${{ '-2': '𝄫', '-1': '♭', 0: '', 1: '♯', 2: '𝄪' }[n.alter] || ''}`;

// ---------------------------------------------------------------- chords

export const CHORDS = [
  { id: 'maj7', label: 'maj7', tones: [[0, 0, '1'], [4, 2, '3'], [7, 4, '5'], [11, 6, '7']], ext: [[14, 1, '9'], [18, 3, '♯11'], [21, 5, '13']] },
  { id: 'm7', label: 'm7', tones: [[0, 0, '1'], [3, 2, '♭3'], [7, 4, '5'], [10, 6, '♭7']], ext: [[14, 1, '9'], [17, 3, '11'], [21, 5, '13']] },
  { id: '7', label: '7', tones: [[0, 0, '1'], [4, 2, '3'], [7, 4, '5'], [10, 6, '♭7']], ext: [[14, 1, '9'], [18, 3, '♯11'], [21, 5, '13']] },
  { id: '7alt', label: '7 (altered)', quality: '7', tones: [[0, 0, '1'], [4, 2, '3'], [10, 6, '♭7']], ext: [[13, 1, '♭9'], [15, 1, '♯9'], [18, 3, '♯11'], [20, 5, '♭13']] },
  { id: 'm7b5', label: 'm7♭5 (ø)', tones: [[0, 0, '1'], [3, 2, '♭3'], [6, 4, '♭5'], [10, 6, '♭7']], ext: [[14, 1, '9'], [17, 3, '11'], [20, 5, '♭13']] },
  { id: 'dim7', label: '°7 (diminished)', quality: 'm7b5', tones: [[0, 0, '1'], [3, 2, '♭3'], [6, 4, '♭5'], [9, 6, '𝄫7']], ext: [] },
];

// ---------------------------------------------------------------- scales

// [semitones, letter steps] per note; `chord` is the chord it belongs to.
const S = (semis, gens) => semis.map((x, k) => [x, gens[k]]);
export const SCALES = [
  { id: 'ionian', label: 'Ionian (major)', chord: 'maj7', notes: S([0, 2, 4, 5, 7, 9, 11], [0, 1, 2, 3, 4, 5, 6]), use: 'maj7 (I). The 4th (11) clashes with the 3rd: pass through it, don\'t sit on it.' },
  { id: 'dorian', label: 'Dorian', chord: 'm7', notes: S([0, 2, 3, 5, 7, 9, 10], [0, 1, 2, 3, 4, 5, 6]), use: 'm7, especially the ii in a ii–V. The natural 6th (13) gives it its bright minor colour.' },
  { id: 'phrygian', label: 'Phrygian', chord: 'm7', notes: S([0, 1, 3, 5, 7, 8, 10], [0, 1, 2, 3, 4, 5, 6]), use: 'm7 as iii in a major key. Dark, Spanish-sounding ♭2.' },
  { id: 'lydian', label: 'Lydian', chord: 'maj7', notes: S([0, 2, 4, 6, 7, 9, 11], [0, 1, 2, 3, 4, 5, 6]), use: 'maj7 (IV, or a modern I). The ♯4 (♯11) removes the clash of the major scale\'s 4th.' },
  { id: 'mixolydian', label: 'Mixolydian', chord: '7', notes: S([0, 2, 4, 5, 7, 9, 10], [0, 1, 2, 3, 4, 5, 6]), use: 'Unaltered dominant 7 (V). The 4th is passing only.' },
  { id: 'aeolian', label: 'Aeolian (natural minor)', chord: 'm7', notes: S([0, 2, 3, 5, 7, 8, 10], [0, 1, 2, 3, 4, 5, 6]), use: 'm7 as vi, or a minor tonic. The ♭6 is darker than Dorian\'s 6.' },
  { id: 'locrian', label: 'Locrian', chord: 'm7b5', notes: S([0, 1, 3, 5, 6, 8, 10], [0, 1, 2, 3, 4, 5, 6]), use: 'm7♭5 (ø), the ii in a minor ii–V. (Locrian ♮2, from melodic minor, is a common alternative.)' },
  { id: 'bebopdom', label: 'Bebop dominant', chord: '7', notes: S([0, 2, 4, 5, 7, 9, 10, 11], [0, 1, 2, 3, 4, 5, 6, 6]), use: 'Mixolydian plus a passing major 7th. Played in 8ths from a chord tone on a beat, the chord tones stay on the beats.' },
  { id: 'bebopmaj', label: 'Bebop major', chord: 'maj7', notes: S([0, 2, 4, 5, 7, 8, 9, 11], [0, 1, 2, 3, 4, 4, 5, 6]), use: 'Major plus a passing ♯5: same idea for maj7 chords.' },
  { id: 'melmin', label: 'Melodic minor (jazz minor)', chord: 'm7', notes: S([0, 2, 3, 5, 7, 9, 11], [0, 1, 2, 3, 4, 5, 6]), use: 'Minor tonic with a major 7th (m(maj7), m6). Its modes give the lydian dominant and altered scales.' },
  { id: 'lyddom', label: 'Lydian dominant', chord: '7', notes: S([0, 2, 4, 6, 7, 9, 10], [0, 1, 2, 3, 4, 5, 6]), use: '7(♯11): dominants that don\'t resolve down a 5th, e.g. the ♭VII7 or a tritone sub.' },
  { id: 'altered', label: 'Altered (super-Locrian)', chord: '7', notes: S([0, 1, 3, 4, 6, 8, 10], [0, 1, 1, 2, 3, 5, 6]), use: '7alt: the V7 that resolves, with every tension altered (♭9, ♯9, ♯11, ♭13).' },
  { id: 'hwdim', label: 'Half-whole diminished', chord: '7', notes: S([0, 1, 3, 4, 6, 7, 9, 10], [0, 1, 1, 2, 3, 4, 5, 6]), use: '7(♭9) with a natural 13: alternating half and whole steps.' },
  { id: 'wholetone', label: 'Whole tone', chord: '7', notes: S([0, 2, 4, 6, 8, 10], [0, 1, 2, 3, 4, 6]), use: '7(♯5) / 7(♭13 ♯11): a floating, symmetrical sound.' },
];

// ---------------------------------------------------------------- harmony in a key

export const DIATONIC_MAJOR = [
  { rn: 'Imaj7', deg: 0, gen: 0, q: 'maj7', fn: 'Tonic' },
  { rn: 'ii7', deg: 2, gen: 1, q: 'm7', fn: 'Subdominant' },
  { rn: 'iii7', deg: 4, gen: 2, q: 'm7', fn: 'Tonic (weak)' },
  { rn: 'IVmaj7', deg: 5, gen: 3, q: 'maj7', fn: 'Subdominant' },
  { rn: 'V7', deg: 7, gen: 4, q: '7', fn: 'Dominant' },
  { rn: 'vi7', deg: 9, gen: 5, q: 'm7', fn: 'Tonic' },
  { rn: 'viiø7', deg: 11, gen: 6, q: 'm7b5', fn: 'Dominant' },
];
export const DIATONIC_MINOR = [
  { rn: 'i7', deg: 0, gen: 0, q: 'm7', fn: 'Tonic' },
  { rn: 'iiø7', deg: 2, gen: 1, q: 'm7b5', fn: 'Subdominant' },
  { rn: '♭IIImaj7', deg: 3, gen: 2, q: 'maj7', fn: 'Tonic' },
  { rn: 'iv7', deg: 5, gen: 3, q: 'm7', fn: 'Subdominant' },
  { rn: 'V7', deg: 7, gen: 4, q: '7', fn: 'Dominant (from harmonic minor)' },
  { rn: '♭VImaj7', deg: 8, gen: 5, q: 'maj7', fn: 'Subdominant' },
  { rn: '♭VII7', deg: 10, gen: 6, q: '7', fn: 'Subdominant / backdoor' },
];

export const INTERVALS = [
  [0, 'Unison', '1'], [1, 'Minor 2nd (half step)', '♭2 / ♭9'], [2, 'Major 2nd (whole step)', '2 / 9'],
  [3, 'Minor 3rd', '♭3 / ♯9'], [4, 'Major 3rd', '3'], [5, 'Perfect 4th', '4 / 11'],
  [6, 'Tritone', '♯4 / ♭5 / ♯11'], [7, 'Perfect 5th', '5'], [8, 'Minor 6th', '♭6 / ♯5 / ♭13'],
  [9, 'Major 6th', '6 / 13'], [10, 'Minor 7th', '♭7'], [11, 'Major 7th', '7'], [12, 'Octave', '8'],
];

// ---------------------------------------------------------------- chapters
// Blocks: p (paragraph), ul (bullets), table ({head, rows}), demo ({type, …}),
// study (lesson ids to practise).

export const CHAPTERS = [
  {
    id: 'time', title: 'Time & swing',
    blocks: [
      { p: 'Jazz is felt in 4/4 with the weight on beats 2 and 4: the hi-hat and the finger snaps land there. Lines are counted in 8th notes: "1 and 2 and 3 and 4 and".' },
      { p: 'Swing means the 8ths are uneven: the note on the beat is longer, the one on the "and" shorter and later, close to a triplet feel (2 + 1). The faster the tempo, the straighter the 8ths become.' },
      { ul: ['Accent the off-beat 8ths lightly and let the on-beat ones relax: this "pushes" the line forward.', 'Some notes are "ghosted": played very softly, almost implied.', 'Triplets and 16ths are ornaments in a swing line; the 8th note is the unit of speech.', 'In bossa nova and Latin styles the 8ths (and 16ths) are straight.'] },
      { study: ['1.1'] },
    ],
  },
  {
    id: 'intervals', title: 'Intervals',
    blocks: [
      { p: 'An interval is the distance between two notes, counted in half steps (semitones). Jazz names intervals by their function above a chord\'s root, so the same distance can have two names (a ♭3 inside the chord, a ♯9 on top of a dominant).' },
      { demo: { type: 'intervals' } },
      { p: 'Half and whole steps make scales; 3rds make chords and arpeggios; 4ths and 5ths make the roots move (most progressions move by 5th).' },
    ],
  },
  {
    id: 'chords', title: 'Chords',
    blocks: [
      { p: 'Chords are built by stacking 3rds. A triad is 1-3-5 (major, minor, diminished or augmented); jazz harmony starts from the 7th chord, 1-3-5-7.' },
      { table: { head: ['Chord', 'Symbol', 'Formula', 'In C'], rows: [
        ['Major 7th', 'Cmaj7 (CΔ)', '1 3 5 7', 'C E G B'],
        ['Minor 7th', 'Cm7 (C–7)', '1 ♭3 5 ♭7', 'C E♭ G B♭'],
        ['Dominant 7th', 'C7', '1 3 5 ♭7', 'C E G B♭'],
        ['Half-diminished', 'Cm7♭5 (Cø)', '1 ♭3 ♭5 ♭7', 'C E♭ G♭ B♭'],
        ['Diminished 7th', 'C°7', '1 ♭3 ♭5 𝄫7', 'C E♭ G♭ B𝄫'],
        ['Minor-major 7th', 'Cm(maj7)', '1 ♭3 5 7', 'C E♭ G B'],
        ['Major 6th / minor 6th', 'C6 / Cm6', '1 3 5 6 / 1 ♭3 5 6', 'C E G A / C E♭ G A'],
      ] } },
      { p: 'The 3rd decides major or minor; the 7th decides the chord type (maj7, ♭7 or 𝄫7). That\'s why the 3rd and 7th are called guide tones. The 5th mostly adds body and is often left out.' },
      { demo: { type: 'chord' } },
      { study: ['1.2'] },
    ],
  },
  {
    id: 'tensions', title: 'Extensions & tensions',
    blocks: [
      { p: 'Above the 7th, stacking 3rds continues: 9, 11, 13 (the 2nd, 4th and 6th, an octave up). These are extensions or tensions: colours added to the chord.' },
      { table: { head: ['Chord', 'Natural tensions', 'Altered / special', 'Careful with'], rows: [
        ['maj7', '9, 13', '♯11 (Lydian)', '11 (clashes with the 3rd)'],
        ['m7', '9, 11', '13 (Dorian)', '♭13 over a ii chord'],
        ['7', '9, 13', '♭9, ♯9, ♯11, ♭13', '11 (only passing, or in a 7sus4)'],
        ['m7♭5 (ø)', '11, ♭13', '9 (Locrian ♮2)', '♭9 (Locrian)'],
        ['°7', 'notes a whole step above each chord tone', '', ''],
      ] } },
      { p: 'The dominant is where the spice goes. A V7 that resolves down a 5th (G7 → C) can take any altered tension: ♭9, ♯9, ♯11 (=♭5), ♭13 (=♯5). They pull strongly towards the notes of the next chord: the ♭9 of G7 (A♭) falls to G, the ♭13 (E♭) to D or E.' },
      { p: 'In minor keys the V7 naturally has ♭9 and ♭13 (from harmonic minor), which is why minor ii–V–i lines sound so dark.' },
      { demo: { type: 'chord', quality: '7alt', root: 'G' } },
      { study: ['9.1', '9.2'] },
    ],
  },
  {
    id: 'scales', title: 'Chord scales (the modes)',
    blocks: [
      { p: 'A chord scale fills in the notes between a chord\'s tones. Starting the major scale from each of its degrees gives the seven modes; each fits one of the key\'s chords.' },
      { table: { head: ['Mode', 'Starts on', 'Chord', 'Character'], rows: [
        ['Ionian', '1st degree', 'Imaj7', 'major; the 4th is an avoid note'],
        ['Dorian', '2nd', 'ii m7', 'minor with a bright 6th'],
        ['Phrygian', '3rd', 'iii m7', 'minor with a dark ♭2'],
        ['Lydian', '4th', 'IVmaj7', 'major with a ♯4'],
        ['Mixolydian', '5th', 'V7', 'major with a ♭7'],
        ['Aeolian', '6th', 'vi m7', 'natural minor'],
        ['Locrian', '7th', 'viiø', 'diminished 5th'],
      ] } },
      { p: 'A scale isn\'t a rule to stay inside: it\'s the "home" notes. Bebop lines leave it constantly with chromatic notes, but the chord tones on the beats come from here.' },
      { demo: { type: 'scale' } },
      { study: ['3.1'] },
    ],
  },
  {
    id: 'jazzscales', title: 'Jazz scales',
    blocks: [
      { p: 'Beyond the modes, a few scales are used all the time in jazz:' },
      { ul: [
        'Bebop dominant: Mixolydian plus a passing major 7th (8 notes). Played in 8ths from a chord tone on a beat, every chord tone lands on a beat. The same idea gives the bebop major scale (passing ♯5) and bebop Dorian (passing 3rd).',
        'Melodic minor (jazz minor): minor with a natural 6th and 7th. Its modes are a whole toolkit: Lydian dominant (4th mode) for 7♯11, altered (7th mode) for 7alt, Locrian ♮2 (6th mode) for ø.',
        'Half-whole diminished: for 7♭9 chords with a natural 13.',
        'Whole tone: for 7♯5 / augmented sounds.',
        'Blues scale (1 ♭3 4 ♯4 5 ♭7) and the major/minor pentatonics: the blues flavour that bebop players mix in.',
      ] },
      { demo: { type: 'scale', scale: 'bebopdom', root: 'G' } },
      { study: ['3.2'] },
    ],
  },
  {
    id: 'harmony', title: 'Harmony in a key',
    blocks: [
      { p: 'Stacking 3rds on each degree of a major scale, using only the scale\'s notes, gives seven chords. Roman numerals name them by degree, so a progression can be talked about in any key.' },
      { demo: { type: 'diatonic' } },
      { p: 'Chords group into functions: tonic (rest: I, iii, vi), subdominant (motion away: ii, IV) and dominant (tension that wants to resolve: V7, viiø). Most jazz progressions are chains of subdominant → dominant → tonic, i.e. ii–V–I.' },
      { p: 'In a minor key the usual chords are iø–V7–i (with V7 borrowed from harmonic minor), plus ♭IIImaj7, iv7, ♭VImaj7 and ♭VII7.' },
    ],
  },
  {
    id: 'progressions', title: 'Progressions',
    blocks: [
      { p: 'Roots in jazz mostly move down a 5th (up a 4th): ii → V → I is the backbone of the repertoire.' },
      { table: { head: ['Progression', 'In C', 'Notes'], rows: [
        ['ii–V–I (major)', 'Dm7 – G7 – Cmaj7', 'the most important cadence in jazz'],
        ['iiø–V7–i (minor)', 'Dø – G7(♭9) – Cm7', 'dark; the V7 takes ♭9, ♭13'],
        ['Turnaround', 'Cmaj7 – A7 – Dm7 – G7', 'I–VI7–ii–V, leads back to the top'],
        ['iii–VI–ii–V', 'Em7 – A7 – Dm7 – G7', 'a longer turnaround'],
        ['Secondary dominant', 'A7 → Dm7', 'the V7 of a chord other than I'],
        ['Tritone substitution', 'D♭7 instead of G7', 'same 3rd and 7th (F and B/C♭), root a ♭5 away; resolves down a half step'],
        ['Backdoor ii–V', 'Fm7 – B♭7 – Cmaj7', 'from the minor iv; resolves up a whole step'],
        ['Cycle of dominants', 'E7 – A7 – D7 – G7 – C', 'chains of V7s down in 5ths'],
      ] } },
      { p: 'Forms built from these: the 12-bar blues (I7 | IV7 | I7 | I7 | IV7 | IV7 | I7 | VI7 | ii7 | V7 | I7 VI7 | ii7 V7, with many variations: the "bebop blues" adds ii–Vs everywhere), rhythm changes (32 bars, AABA, with I–vi–ii–V turnarounds in the A sections and a cycle of dominants in the bridge), and the many 32-bar song forms.' },
      { p: 'The circle of 5ths (C – F – B♭ – E♭ – A♭ – D♭ – G♭ – B – E – A – D – G) is both the order of keys and the order chords love to move in. Practising through it is practising the way the music moves.' },
      { study: ['2.2', '9.2', '10.2'] },
    ],
  },
  {
    id: 'guide', title: 'Guide tones & voice leading',
    blocks: [
      { p: 'The 3rd and 7th of each chord form two smooth inner voices. In a ii–V–I the 7th of one chord falls a half or whole step to the 3rd of the next, and the 3rd stays put (becoming the 7th of the next chord).' },
      { demo: { type: 'line', chords: 'Dm7 | G7 | Cmaj7 | Cmaj7', notes: 'F4/h C5/h | B4/h F4/h | E4/h B4/h | E4/h B4/h' } },
      { p: 'A bebop line is often a decorated guide-tone line: the 3rds and 7ths land on strong beats (especially beat 1 of each chord), and everything else leads into them.' },
      { study: ['2.1', '2.2'] },
    ],
  },
  {
    id: 'lines', title: 'Building bebop lines',
    blocks: [
      { p: 'The language of bebop can be summed up in a handful of rules, each of which the Study tab practises:' },
      { ul: [
        'Chord tones on the beats, everything else on the "and"s (non-chord notes resolve right away).',
        'When a scale run drifts off the beats, add one chromatic passing note in a whole-step gap, on an off-beat (the bebop-scale principle).',
        'Aim for a target (3rd or 7th of the next chord on its beat 1) and work backwards.',
        'Approach targets from a half step below or above, on the "and" before them.',
        'Enclose targets: the scale note above, the half step below, then the target.',
        'Use arpeggios from the 3rd (3-5-7-9) to sound modern; arpeggio up and scale down is the classic shape (and its reverse for variety).',
        'Change direction often (every 2–6 notes), usually at a target; after a leap, turn back.',
        'Put the spice on the dominant (♭9, ♯9, ♭13) and resolve it into the next chord.',
      ] },
      { demo: { type: 'line', chords: 'Gm7 | C7 | Fmaj7 | Fmaj7', notes: 'r Bb4 D5 F5 A5 G5 F5 E5 | Eb5 D5 C5 Bb4 Ab4 G4 Bb4 D5 | C#5 Eb5 D5 C5 A4 F4 E4 G4 | A4/q r/q r/h' } },
      { study: ['1.3', '3.2', '4.1', '5.1', '6.1', '6.2', '7.1'] },
    ],
  },
  {
    id: 'rhythm', title: 'Rhythm & phrasing',
    blocks: [
      { ul: [
        'Start phrases on an "and", after a short rest: it gives the line its forward motion. End them on an off-beat, often with a short accented note.',
        'The "doo-dat" ending: the last note of a phrase drops a 4th or more to a chord tone (root, 5th or 3rd), played short and accented, then a rest. Over Cmaj7: C → G.',
        'Anticipate changes: play the next chord\'s note on the "and" before it and tie it over.',
        'Triplet turns (a quick circle around a note in one beat) and short 16th bursts are ornaments, not the main rhythm.',
        'Breathe: leave space between phrases. Vary phrase lengths (2 bars, 1 bar, 3 bars) and let some phrases cross the bar line or the form.',
        'Develop ideas: repeat a motif, move it to another chord (sequence), answer it (call and response), or vary its rhythm.',
      ] },
      { study: ['8.1', '8.2', '8.3'] },
    ],
  },
  {
    id: 'practice', title: 'How to practise',
    blocks: [
      { ul: [
        'Slow first, perfectly in time, with the band on; then speed it up (Practice → Speed up).',
        'Every idea in all 12 keys, round the circle of 5ths (Practice → 12 keys).',
        'Then play it yourself over the changes: switch Minus 1 on (with 12 keys or Speed up if you like) and the band plays without the melody.',
        'Sing what you play: if you can sing it, you can hear it.',
        'Learn lines from records and transcriptions; analyse them (Analyse on) and borrow the shapes.',
        'Record yourself over a Minus 1 track and listen back honestly.',
        'Little and often: one idea, one progression, many keys.',
      ] },
      { study: ['10.1', '10.3'] },
    ],
  },
  {
    id: 'glossary', title: 'Glossary',
    blocks: [
      { table: { head: ['Term', 'Meaning'], rows: [
        ['Anticipation', 'a note of the next chord played early (usually an 8th) and held over the change'],
        ['Approach note', 'a note a half (or whole) step from a target, played just before it'],
        ['Avoid note', 'a scale note that clashes if held over the chord (e.g. the 4th over maj7)'],
        ['Changes', 'the chord progression of a tune'],
        ['Chorus', 'one time through the whole form'],
        ['Comping', 'accompanying with chords, rhythmically'],
        ['Doo-dat', 'a phrase ending: a drop of a 4th or more to a short, accented chord tone, then a rest'],
        ['Enclosure', 'notes above and below a target before landing on it'],
        ['Guide tones', 'the 3rd and 7th of a chord'],
        ['Head', 'the composed melody of a tune'],
        ['Lick', 'a short, often-used melodic phrase'],
        ['Turnaround', 'chords at the end of a section that lead back to the top'],
        ['Tritone sub', 'replacing a V7 with the dominant a ♭5 away'],
        ['Upper structure', 'an arpeggio built from the 3rd or higher of a chord (e.g. 3-5-7-9)'],
      ] } },
    ],
  },
];

/** Plain text of a chapter, for search. */
export function chapterText(c) {
  return [c.title, ...c.blocks.map((b) => b.p || (b.ul || []).join(' ') || (b.table ? b.table.rows.flat().join(' ') : ''))].join(' ').toLowerCase();
}
