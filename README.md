# JazzLicks

Write short jazz phrases (1–8 bars) on a treble staff, add chord symbols, and hear them played back on piano or classical (nylon) guitar.

**Live app:** https://benjyalper.github.io/JazzLicks/

## Features

- Treble-clef notation in a hand-written jazz style (VexFlow + Petaluma font)
- Chord symbols above the staff: all 12 roots × maj7, m7, m7♭5 (ø), 7. Up to two per bar (beats 1 and 3)
- Play / pause per lick, with piano or classical guitar, tempo, count-in and loop
- Rhythm section generated from the chords: **Swing** (walking bass, ride cymbal, hi-hat on 2 & 4) or **Bossa** (comping on 16ths 2, 5, 9, 12 on piano or guitar; bass on root (beat 1) and fifth (beat 3); shaker in 16ths; wooden clave on 16ths 1, 4, 7, 10, 13). Bass and drums can each be switched off
- Chords can be **Held** (sustained), **Comping** (rhythmic, in the style) or **Off**
- Key signatures (changing the key transposes all notes and chords), accidentals, dotted notes, triplets, rests, ties
- Chord degrees under the notes (intervals above the root: 1, ♭3 / 3, ♭5 / 5, ♭7 / 7 for chord tones; ♭9, 9, ♯9, 11, ♯11, ♭13, 13 for tensions in orange), switchable per lick
- Practice: **12 keys** (the lick moves round the circle of fourths each time, and the notation follows), **Speed up** (+4 bpm each time round), and a **Minus 1** switch: the band plays the changes without the melody so you play the line yourself (it works with 12 keys and Speed up too)
- Groups and subgroups inside each tab (e.g. Licks › Minor 251 › Bebop): collapsible, with + to add a piece and ⋯ for **New subgroup…** and **Rename…**; a piece's **⋯ → Group…** can also make a new group inside an existing one. A group picker next to the search box (or **⋯ → Show only this group**) shows just one group and its subgroups, and **+ New** then adds to that group. Plus search
- A text box under each lick for your notes
- Licks are saved in the browser, and **Sync** keeps them the same on all your devices (via a private GitHub gist). Export / Import makes backup files

## Analyse and "What next?"

Tick **Analyse** on any lick to see what each note is doing:
- **Colours:** green = chord tone on the beat, light green = chord tone off the beat, orange = chromatic approach, pink = enclosure, grey = passing note, violet = tension. A **→** marks an anticipation (the next chord's note played an 8th early).
- **Scorecard:** chord tones on the beat (%), chromatic approaches, enclosures, chord changes reached by a guide tone (3rd/7th) by step, anticipations, tensions on dominants, and phrases starting off the beat.

While **writing** with Analyse on, select a note and the **What next?** coach shows how many 8ths are left before the next chord and ways to get there:
- the scale run up and down (and whether it lands on a chord tone);
- where one chromatic passing note fixes a weak landing;
- a chromatic approach into the next chord's 3rd or 7th;
- an enclosure of that note.

Each has **▶ Hear** and **Insert**.

The coach's **Look ahead** switch sets how far it plans: **Next chord**, **2 chords**, **To the resolution** (the next maj7, or a minor chord reached from its V7) or the **Whole lick**. Beyond the next chord it builds complete lines that land on a chord tone at every change, in contrasting styles:
- **Guide tones all the way:** the nearest 3rd or 7th each time.
- **Scale runs, chromatic only where needed.**
- **Enclose every change.**

Each line lists its landings step by step.

### Bebop line generator

Under the coach, the **🎷 Bebop line generator** writes a line from the selected note through the changes set by Look ahead. It always lands a 3rd or 7th on beat 1 of each change. Settings (remembered):
- **Shape:** arpeggio up and scale down, scale up and arpeggio down, or mixed.
- **Turn after:** run length before the line changes direction, chosen at random each time between two numbers (default 2–5), with an option to also turn at targets (a chord tone on the beat).
- **Chromatic:** how often a chromatic passing note fills a whole-step gap on an off-beat (low, medium or high).
- **Into changes:** chromatic approach, enclosure, a mix, or plain.

On/off switches add the rest of the bebop accent:
- **Breaks (level 1–4):** rests that end a phrase; the next phrase usually comes in on an "and". Level 4 gives the most and longest breaks, with short phrases between them.
- **Doo-dat:** with Breaks on, most phrases end in a "doo-dat": a short chord tone a 4th to a 6th below the last note, then the rest.
- **Leaps:** now and then a jump of a 6th to an octave to a chord tone, at a turn or after a break, answered by turning back.
- **Rhythm:** triplet turns on the beat, and anticipated landings (struck on the "and" before the change and tied over).
- **Durations, from … to …:** mixes note lengths within the range you set (16th, 8th, quarter, dotted quarter, half) the way bebop uses them:
  - 8ths carry the line;
  - 16ths come in quick pairs;
  - quarters, dotted quarters and halves sit on chord tones, longer ones only on strong beats.

  Off gives all 8ths.

The landings stay on the changes whatever the rhythm.

**🎲 New line** gives another variation; **▶ Hear** and **Insert** as in the coach.

The coach and generator treat a lick as a cycle: from the last bar, lines lead back to bar 1's chord. If the lick starts on a chord tone, they land on that exact first note, so Insert fills only to the end of the lick. **▶ Hear** swings the 8ths, like playback; Bossa licks stay straight.

## Study: bebop lines, step by step

The **Study** tab is a course in 10 units and 24 lessons:

1. Time & chord tones
2. Guide tones
3. Scales & the chromatic passing note
4. Approach notes
5. Enclosures
6. Arpeggio shapes
7. Line shape (turns, leaps)
8. Rhythm & phrasing (off-beat starts, anticipations, triplet turns, doo-dat endings)
9. Dominant colour (♭9, minor ii–V–i)
10. Putting it together (12 keys, bebop blues, recording yourself)

Each lesson gives:
- the idea and what to listen for;
- an **example** to play, coloured by Analyse;
- an **exercise** lick with the chords set, for you to write your own line (Analyse and the coach help);
- **Check my line**, which checks the line against the lesson's goals and marks the lesson done when everything passes;
- practice steps.

**Study key** at the top keeps the whole course in one key (examples and exercises are transposed, and the "12 keys" steps become optional). Progress syncs with your collection, per **learner name** ("Me" by default, change it at the top of Study). Use the same name on all your devices; anyone sharing the collection picks their own.

Each lesson keeps a **practice log**: days practised, when last, the fastest tempo you've played its exercise at (Speed up passes included) and the keys covered in 12-keys practice. It's shown as a badge on the lesson row and in the lesson. Playing, writing or checking the exercise counts as practice.

Finished lessons you haven't practised for a week show up under **Time to review**.

## Theory

The **Theory** tab is a reference in 13 chapters:

1. Time & swing
2. Intervals
3. Chords
4. Extensions & tensions
5. Chord scales
6. Jazz scales
7. Harmony in a key
8. Progressions
9. Guide tones & voice leading
10. Building bebop lines
11. Rhythm & phrasing
12. How to practise
13. Glossary

Interactive parts:
- a playable interval table;
- a **chord explorer** (any root, all chord types, tensions);
- a **scale explorer** (modes, bebop, melodic minor, Lydian dominant, altered, diminished, whole tone);
- the chords of any major or minor key with their functions;
- playable example lines coloured by Analyse.

Each chapter links to the Study lessons that practise it, and the search box filters chapters. The coach, the line generator and the Analyse scorecard have **📖** buttons that open the matching chapter in a pop-up, without leaving the lick. With a Study key chosen, the note and chord names in the lesson text are transposed into that key too.

## Ear: guide-tone ear training

The **Ear** tab plays (and shows) a random chord and asks for one of its notes. Find it by singing or playing, then press **Answer**: the note turns orange on the staff and you hear the chord, then that note on its own.

- **Chords**: m7, 7, maj7, or any mix (All = random functions).
- **Find**: 3rds, 7ths, guide tones (3rd or 7th) or chord tones (1, 3, 5 or 7).
- **Show**: chord name and notes, notes only, name only, or ear only (nothing until you answer).
- **Inversions** voices the chord with the 3rd, 5th or 7th at the bottom; **Play each new chord** plays it as soon as the next question appears.
- **With the chat:** say "quiz me on the 7ths of dominant chords" (or any mix). The chat opens the quiz, you answer by naming the note ("B flat"), it tells you right or wrong, plays the answer, keeps score and goes on; "again" replays the chord. Works hands-free with 🎧.
- ▶ Chord and ▶ Arpeggio replay it; after answering, ✓ Got it / ✗ Missed keep a score for the session. Keys: Enter or space = Answer, then Next; C = chord again.

## Ask: the chat assistant

**Ask** (top right) opens a chat with Claude that knows the app. Type, or tap 🎤 and talk (Chrome, Edge and Safari); tap 🔊 in the chat header (or tick "Read replies aloud" in ⚙) to hear the answers; questions asked with 🎤 are always answered aloud. **Studio voices** (Nova and Shimmer, female; Onyx and Ash, male) sound the same on the phone and the computer: choose one under ⚙ → Voice and paste an OpenAI API key (platform.openai.com → API keys; about 1–2 cents per minute of speech, billed by OpenAI; the key stays in that browser, never synced). If the key fails, the chat falls back to the device's voice. Without a key, the chat picks the best voice your device has (and reads chord names the way musicians say them); choose another under ⚙ → Voice and press ▶ Test. On iPhone you can add better voices free: Settings → Accessibility → Spoken Content → Voices → English, then a voice marked Enhanced or Premium. It can:

- find, read and **analyse** any lick (degrees over each chord, targets, approaches, enclosures, tensions, the scorecard): "analyse the degrees of example 3" (numbers follow the order on screen);
- **create** licks, scales, Minus 1 tracks and Cats lines, in any key, tab and group: "create a minor ii–V–i in D", "make a Minus 1 track: Dm7 | G7 | Cmaj7, 4 bars";
- **generate** a line with the bebop line generator and its settings;
- **change** an item (title, group, tempo, style, Practice, Minus 1, its notes) or **transpose** it; the app's Undo takes a change back;
- **show** and **play** items, and explain any Study lesson in your study key.

**🎧 Conversation** is hands-free: it listens continuously, sends what you said when you pause (2 seconds by default, set in ⚙; it waits longer if you stop on "…and", "…over the", "um"), reads the answer aloud with the mic off, then listens again. Tap the status line to interrupt the answer or to send at once; say "stop" or tap End to finish.

**▾ makes the chat small**: a strip at the bottom with the latest messages and the input, so you can see and use the app while you talk (on a phone it shrinks by itself when the assistant shows you something). **▴** makes it big again.

It never deletes anything. It needs your own Anthropic API key (console.anthropic.com → API keys; usage is billed to that account). The key is stored in that browser only and is **not** synced or included in the sync link, so each person and device adds their own. It uses Claude Opus 5.6 (`claude-opus-5-6`), called straight from the page with the Anthropic SDK (`lib/anthropic-sdk.js`, Apache-2.0, loaded only when the chat is first opened).

## Recording yourself (Minus 1)

Each **Minus 1** track has a **● Rec** button. It asks for the microphone, plays a bar of count-in and then loops the track while recording you; press **■ Stop** when you're done. The take appears under the track: listen to it, balance **Track** and **You**, fine-tune the **Timing**, and **Download MP3** (or WAV). Press **⏱** once per device to calibrate: clap (or play a short note) on 10 clicks, and the app measures the delay between the sound leaving the device and your playing coming back in, then lines every take up by it. The track is recorded straight from the app, so use headphones and the microphone only hears you. Takes aren't stored in the app, so download the ones you want to keep. The MP3 encoder is [lamejs](https://github.com/zhuker/lamejs) (LGPL, in `lib/`).

## Copying between licks

While editing, switch the toolbar from **✎ Write** to **⬚ Select**. In Select mode the staff never adds notes:

- **Tap the first note, then the last note** to select the notes between them (any number, even across bars). Or **drag** across the staff (computer) / **press and hold, then slide** (phone). Tap an empty bar to pick the whole bar.
- When you let go, a menu opens next to the selection:
  - **Copy**: copy just the selected notes, or the whole bar(s) with their chords.
  - **Paste**: put copied bars into, before or after the selected bar, or put copied notes in place of, before or after the selection.
  - **Change**: 8va ▲▼ and ½ ▲▼.
  - **More**: New lick, Delete notes, or remove the bars.

Copied notes and bars stay available in this browser, so you can paste them into any lick. Each lick's **⋯** menu also has **Copy all bars**, **Paste copied bars** and **New lick from copied**. Pasting into an empty lick takes the copied key too.

## Tabs

Pieces are grouped into **Licks**, **Scales**, **Minus 1** and **Cats** (lines by artist, e.g. Cats › Coleman Hawkins, Cats › Barry Galbraith) (chords only, for playing along). Older pieces are sorted automatically (no notes → Minus 1, Hebrew name → Licks, otherwise Scales); use **⋯ → Move to** to put anything elsewhere.

The Cats tab starts with an index of Barry Galbraith's *The Fingerboard Workbook* (fingering examples, II–V–I major and minor in all keys, and the standard progression): each entry has the key, chord changes and length, and the notes are entered from your own copy of the book.

## Editing

When a bar is full, inserting a note pushes the following notes on into the next bar (up to 8 bars). On phones the editing toolbar sits at the bottom of the screen, and scrolling never adds notes.


Press **Edit** on a lick (or double-click the staff).

| Action | Mouse / touch | Keyboard |
| --- | --- | --- |
| Add a note | Click/tap the staff (an empty spot puts it on that beat) | `A`–`G` |
| Select a note | Click it | `←` `→` |
| Change pitch | Drag the selected note up/down, or ▲▼ | `↑` `↓` (Shift = octave) |
| Note length | Toolbar | `1` 16th · `2` 8th · `3` quarter · `4` half · `5` whole |
| Dot / triplet / rest / tie | Toolbar | `.` / `/` / `R` / `T` |
| Sharp / flat / natural | Toolbar | `+` / `-` / `N` |
| Delete | 🗑 | `Backspace` |
| Chord | Click above the staff | — |
| Play / pause | ▶ | `Space` |
| Select notes or bars | ⬚ Select mode: drag, or hold and slide, or tap | Shift+click, Shift+←→, `Ctrl+A` |
| Copy / paste / duplicate | The menu that opens on a selection (whole bars copy with their chords; paste works in any lick) | `Ctrl+C` / `Ctrl+V` / `Ctrl+D` |
| New lick from a selection | Selection menu → New lick | — |
| Octave / semitone (selection) | 8va ▲▼, ½ ▲▼ | Shift+↑↓ / ↑↓ |
| Overwrite instead of insert | Replace | — |
| Undo | ↶ | `Ctrl+Z` |

## Updates reach every device

`python3 tools/stamp.py` gives each script and stylesheet a version (a hash of its contents) in `index.html`, including an import map for the ES modules, so browsers and phones load new code after an update instead of an old cached copy. Run it before each commit (a local git pre-commit hook can do it).

## Running locally

It's a static site with no build step. Serve the folder with any web server, for example:

```
python -m http.server 8000
```

then open http://localhost:8000. (Opening `index.html` directly from disk won't work because browsers block ES modules on `file://`.)

Sounds are streamed from the Tone.js Salamander piano and the tonejs-instruments guitar samples, so playback needs an internet connection.

## Sync between devices

Press **Sync** in the top bar:

1. Create a GitHub key with the link in the dialog (only the `gist` permission is needed, and it's pre-selected).
2. Paste it and press **Connect**. Your licks are stored in a private gist named `jazzlicks.json`.
3. Press **Copy link** and open that link on your phone or other computer. Sync turns on there automatically.

Each lick keeps the most recently edited version, and deletions carry over to other devices. The key stays in the browser on your devices; the sync link contains it, so only send it to yourself.
