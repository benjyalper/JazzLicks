import {
  KEY_SIGS, DURATIONS, TRIPLET_DURATIONS, DUR_TICKS, MEASURE_TICKS, transposeMeasures, CHORD_QUALITIES, CHORD_ROOTS, chordText,
  keyAlter, isFlatKey, fromDiatonic, diatonicIndex, MIN_DIATONIC, MAX_DIATONIC,
  noteTicks, measureTicks, midi, prettyRoot, pitchLabel, STEPS, spellMidi,
} from './music.js';
import { renderPhrase, hitTest, ghostAt, noteElement, diatonicUnder, pointAt } from './render.js';
import { player, previewNote, warmUp, unlockAudio, setAudioSessionType } from './player.js';
import { openMic, startCapture, mixTake, encodeWav, encodeMp3, calibrate, storedLatencyMs } from './recorder.js';
import { STYLES } from './backing.js';
import { initSync, notifyChange, connect, disconnect, syncNow, syncInfo } from './sync.js';
import { seedCats, seedCatsNotes, seedOriginals } from './seed.js';
import { UNITS, LESSONS, exampleFor, exerciseFor, runChecks, phraseFrom, inKeyText } from './study.js';
import { CHAPTERS, CHORDS, SCALES, INTERVALS, DIATONIC_MAJOR, DIATONIC_MINOR, ROOTS, rootLabel, spell, noteLabel, chapterText, readableRoot } from './theory.js';
import { initAssistant } from './assistant.js';
import { renderEar } from './ear.js';
import { analysePhrase, coach, ROLES, noteName, LOOK_AHEAD, generateLine, GEN_DEFAULTS, TICKS, DUR_STEPS } from './analyse.js';

const STORAGE_KEY = 'jazzlicks.v1';
const MAX_MEASURES = 8;

// ---------------------------------------------------------------- state

const state = {
  phrases: [],
  editingId: null,
  sel: null, // { m, i } in the phrase being edited (the cursor / range start)
  selEnd: null, // { m, i } other end of a selected range, or null
  mode: 'write', // 'write': taps add notes · 'select': taps/drags select, for copy & paste
  area: null, // Select mode: { m0, m1, whole } — the bars the selection touches
  replace: false, // Replace mode: tapping overwrites instead of inserting
  tool: { dur: '8', dots: 0, trip: false },
  undo: [], // [{ id, json }]
  deleted: {}, // id -> time deleted (so deletions sync to other devices)
  study: {}, // course progress per learner (synced): { key: { name, lessons: { id: record } } }
  orderUpdatedAt: 0,
};
const cards = new Map(); // id -> { el, host, layout, playBtn, ... }

const uid = () => Math.random().toString(36).slice(2, 10);
const emptyMeasure = () => ({ chords: [null, null], notes: [] });
const N = (step, alter, oct, dur = '8', extra = {}) => ({ rest: false, step, alter, oct, dur, dots: 0, tie: false, ...extra });
const R = (dur = '8') => ({ rest: true, dur, dots: 0, tie: false });

function newPhrase(category = 'licks') {
  return {
    id: uid(), title: CATEGORIES.find((c) => c.id === category).newTitle, category,
    keySig: 'C', tempo: 160, instrument: 'piano',
    style: 'swing', chords: 'comp', bass: true, drums: true, countIn: false, loop: false,
    degrees: category !== 'minus1',
    measures: [emptyMeasure(), emptyMeasure()], text: '',
  };
}

// ---------------------------------------------------------------- tabs

const CATEGORIES = [
  { id: 'licks', label: 'Licks', newTitle: 'New lick', empty: 'No licks yet.' },
  { id: 'scales', label: 'Scales', newTitle: 'New scale', empty: 'No scales yet.' },
  { id: 'minus1', label: 'Minus 1', newTitle: 'New track', empty: 'No Minus 1 tracks yet (chords only, no notes).' },
  { id: 'cats', label: 'Cats', newTitle: 'New line', empty: 'No lines from the cats yet. Group them by artist with ⋯ → Group….' },
  { id: 'study', label: 'Study', newTitle: 'New exercise', empty: '' },
  { id: 'theory', label: 'Theory', newTitle: 'New lick', empty: '', pages: true },
  { id: 'ear', label: 'Ear', newTitle: 'New lick', empty: '', pages: true },
];
const TAB_KEY = 'jazzlicks.tab';
const HEBREW = /[\u0590-\u05FF]/;

const hasNotes = (p) => (p.measures || []).some((m) => m.notes.some((n) => !n.rest));

// Which tab a piece belongs to. Pieces moved by hand keep their tab; older
// pieces are sorted automatically (nothing is changed or removed by this).
function categoryOf(p) {
  if (p.category && CATEGORIES.some((c) => c.id === p.category)) return p.category;
  if (!hasNotes(p)) return 'minus1';
  if (p.id === 'example-hawkins' || HEBREW.test(p.title || '')) return 'licks';
  return 'scales';
}

let activeTab = 'licks';
try {
  const saved = localStorage.getItem(TAB_KEY);
  if (CATEGORIES.some((c) => c.id === saved)) activeTab = saved;
} catch (e) { /* ignore */ }

function setTab(id) {
  activeTab = id;
  try { localStorage.setItem(TAB_KEY, id); } catch (e) { /* ignore */ }
  if (state.editingId && categoryOf(byId(state.editingId) || {}) !== id) {
    state.editingId = null;
    state.sel = null;
  }
  closeChordPicker();
  renderAll();
  window.scrollTo({ top: 0 });
}

function renderTabs() {
  const bar = $('#tabs');
  bar.innerHTML = '';
  for (const c of CATEGORIES) {
    const count = state.phrases.filter((p) => categoryOf(p) === c.id).length;
    bar.append(h('button', {
      class: 'tab' + (activeTab === c.id ? ' on' : ''), role: 'tab', 'aria-selected': activeTab === c.id ? 'true' : 'false',
      onclick: () => setTab(c.id),
    }, c.label, c.pages ? null : h('span', { class: 'tab-count' }, String(count))));
  }
  renderGroupPicker();
  const cat = CATEGORIES.find((c) => c.id === activeTab);
  $('#new-lick').innerHTML = `+ New<span class="long"> ${cat.newTitle.replace('New ', '')}</span>`;
}

function moveToCategory(id, category) {
  const p = byId(id);
  if (!p) return;
  p.category = category;
  if (state.editingId === id) { state.editingId = null; state.sel = null; }
  save();
  renderAll();
  toast(`Moved “${p.title}” to ${CATEGORIES.find((c) => c.id === category).label}.`);
}

// One-time safety copy of everything before the tabs version first runs.
function backupOnce() {
  try {
    const key = 'jazzlicks.backup.before-tabs';
    if (!localStorage.getItem(key)) {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) localStorage.setItem(key, raw);
    }
  } catch (e) { /* ignore */ }
}

// Transcribed from the Coleman Hawkins "Desafinado" example.
function exampleLick() {
  return {
    id: 'example-hawkins', // fixed id so every device shares the same example
    updatedAt: 0,
    title: 'Hawkins – Desafinado (minor ii–V)',
    keySig: 'F', tempo: 150, instrument: 'piano', style: 'latin', bass: true, drums: true, countIn: false, loop: false,
    measures: [
      {
        chords: [{ root: 'E', quality: 'm7b5' }, null],
        notes: [R('8'), N('C', 0, 5), N('B', -1, 4), N('G', 0, 4), N('A', 0, 4), N('C', 1, 5), N('D', 0, 5), N('F', 0, 5)],
      },
      {
        chords: [{ root: 'A', quality: '7' }, null],
        notes: [N('E', 0, 5), N('G', 0, 4), N('A', 0, 4), N('B', -1, 4), N('C', 1, 5), N('E', 0, 5), N('G', 0, 5), N('B', -1, 5)],
      },
    ],
    text: 'Eø → A7(♭9) arpeggio line. Starts on the ♭7 of Eø, lands on the 3rd (C♯) of A7 and climbs to the ♭9.',
  };
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      if (Array.isArray(data.phrases)) {
        state.phrases = data.phrases;
        state.deleted = data.deleted || {};
        state.orderUpdatedAt = data.orderUpdatedAt || 0;
        state.study = data.study || {};
        rememberSaved();
        return;
      }
    }
  } catch (e) { /* ignore */ }
  state.phrases = [exampleLick()];
  rememberSaved();
}

// What each lick looked like when last saved, to know which ones changed.
const savedJson = new Map();
let savedOrder = '';
const contentJson = (p) => JSON.stringify({ ...p, updatedAt: undefined });

function rememberSaved() {
  savedJson.clear();
  for (const p of state.phrases) savedJson.set(p.id, contentJson(p));
  savedOrder = state.phrases.map((p) => p.id).join();
}

// Give changed licks a new timestamp (the newest version wins when syncing).
function stampChanges() {
  const now = Date.now();
  for (const p of state.phrases) {
    const j = contentJson(p);
    if (savedJson.get(p.id) !== j) {
      p.updatedAt = now;
      savedJson.set(p.id, j);
    }
  }
  const order = state.phrases.map((p) => p.id).join();
  if (order !== savedOrder) {
    state.orderUpdatedAt = now;
    savedOrder = order;
  }
}

function writeLocal() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      version: 2, phrases: state.phrases, deleted: state.deleted, orderUpdatedAt: state.orderUpdatedAt, study: state.study,
    }));
  } catch (e) {
    toast('Could not save in this browser (storage is full or blocked).');
  }
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    stampChanges();
    writeLocal();
    notifyChange();
  }, 250);
}

function syncData() {
  stampChanges();
  return { phrases: state.phrases, deleted: state.deleted, orderUpdatedAt: state.orderUpdatedAt, study: state.study };
}

// Apply licks merged from another device, re-drawing only what changed.
function applySynced(data) {
  const before = new Map(state.phrases.map((p) => [p.id, JSON.stringify(p)]));
  const orderBefore = state.phrases.map((p) => p.id).join();
  // Where each lick is listed (tab and group): if that changes the whole list is redrawn.
  const placeOf = (list) => list.map((p) => `${p.id}:${categoryOf(p)}:${p.group || ''}`).join('|');
  const placesBefore = placeOf(state.phrases);
  state.phrases = data.phrases;
  state.deleted = data.deleted;
  state.orderUpdatedAt = data.orderUpdatedAt;
  const studyChanged = JSON.stringify(state.study) !== JSON.stringify(data.study || {});
  state.study = data.study || {};
  if (studyChanged && activeTab === 'study') { rememberSaved(); writeLocal(); return renderAll(); }
  rememberSaved();
  writeLocal();
  if (state.editingId && !byId(state.editingId)) { state.editingId = null; state.sel = null; }
  if (player.currentId && !byId(player.currentId)) player.stop();
  if (state.phrases.map((p) => p.id).join() !== orderBefore || placeOf(state.phrases) !== placesBefore) return renderAll();
  for (const p of state.phrases) {
    if (before.get(p.id) === JSON.stringify(p)) continue;
    const ref = cards.get(p.id);
    if (ref && ref.el.contains(document.activeElement)) continue; // don't interrupt typing
    if (state.editingId === p.id) state.sel = null;
    rebuildCard(p.id);
  }
}

const byId = (id) => state.phrases.find((p) => p.id === id);
const editing = () => byId(state.editingId);

function snapshot(phrase) {
  state.undo.push({ id: phrase.id, json: JSON.stringify(phrase) });
  if (state.undo.length > 100) state.undo.shift();
}

function undo() {
  const last = state.undo.pop();
  if (!last) return toast('Nothing to undo');
  const idx = state.phrases.findIndex((p) => p.id === last.id);
  if (idx < 0) return;
  state.phrases[idx] = JSON.parse(last.json);
  clearSelection();
  closeSelMenu();
  save();
  rebuildCard(last.id);
}

// ---------------------------------------------------------------- ui helpers

const $ = (sel, root = document) => root.querySelector(sel);

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(c));
  }
  return el;
}

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

const ICONS = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>',
  loading: '<svg viewBox="0 0 24 24" aria-hidden="true" class="spin"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2.5" stroke-dasharray="30 60"/></svg>',
};

// Small note-value icons for the toolbar.
function durIcon(dur) {
  const filled = dur !== 'w' && dur !== 'h';
  const stem = dur !== 'w';
  const flags = dur === '8' ? 1 : dur === '16' ? 2 : 0;
  let s = `<svg viewBox="0 0 20 26" aria-hidden="true" class="dur-icon">`;
  s += `<ellipse cx="7" cy="20" rx="5" ry="3.6" transform="rotate(-22 7 20)" ${filled ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="1.6"'}/>`;
  if (stem) s += `<path d="M11.4 19V2.5" stroke="currentColor" stroke-width="1.5"/>`;
  for (let f = 0; f < flags; f++) s += `<path d="M11.4 ${2.5 + f * 5}c1 3 6 4 5 9" fill="none" stroke="currentColor" stroke-width="1.6"/>`;
  return s + '</svg>';
}
const DUR_NAMES = { '16': 'Sixteenth', '8': 'Eighth', q: 'Quarter', h: 'Half', w: 'Whole' };

// ---------------------------------------------------------------- building cards

let searchQuery = '';
const COLLAPSED_KEY = 'jazzlicks.collapsed';
let collapsed = new Set();
try { collapsed = new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY)) || []); } catch (e) { /* ignore */ }

function toggleGroup(key) {
  if (collapsed.has(key)) collapsed.delete(key);
  else collapsed.add(key);
  try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed])); } catch (e) { /* ignore */ }
  renderAll();
}

// Which group each tab is showing ('' = everything, NO_GROUP = pieces not in a group).
const GROUP_VIEW_KEY = 'jazzlicks.groupView';
const NO_GROUP = '\u0000none';
let groupViews = {};
try { groupViews = JSON.parse(localStorage.getItem(GROUP_VIEW_KEY)) || {}; } catch (e) { /* ignore */ }

function groupView() {
  const v = groupViews[activeTab] || '';
  if (!v) return v;
  if (v === NO_GROUP) return state.phrases.some((p) => categoryOf(p) === activeTab && !p.group) ? v : '';
  return groupPaths(activeTab).includes(v) ? v : ''; // that group no longer exists
}

function setGroupView(v) {
  groupViews[activeTab] = v;
  try { localStorage.setItem(GROUP_VIEW_KEY, JSON.stringify(groupViews)); } catch (e) { /* ignore */ }
  renderAll();
  window.scrollTo({ top: 0 });
}

const inView = (p, v) => !v || (v === NO_GROUP ? !p.group : !!p.group && (p.group === v || p.group.startsWith(v + GROUP_SEP)));

function renderGroupPicker() {
  const sel = $('#group-view');
  const paths = activeTab === 'study' || activeTab === 'theory' || activeTab === 'ear' ? [] : groupPaths(activeTab);
  sel.hidden = !paths.length;
  sel.innerHTML = '';
  if (!paths.length) return;
  const v = groupView();
  const ungrouped = state.phrases.some((p) => categoryOf(p) === activeTab && !p.group);
  sel.append(
    h('option', { value: '', selected: v === '' }, 'All groups'),
    ...paths.map((g) => {
      const parts = groupParts(g);
      return h('option', { value: g, selected: v === g }, '\u00a0\u00a0\u00a0'.repeat(parts.length - 1) + parts[parts.length - 1]);
    }),
    ungrouped ? h('option', { value: NO_GROUP, selected: v === NO_GROUP }, 'Not in a group') : null);
  sel.classList.toggle('on', !!v);
}

const matches = (p, q) => !q || `${p.title || ''} ${p.text || ''} ${p.group || ''}`.toLowerCase().includes(q);

function renderAll() {
  const list = $('#licks');
  list.innerHTML = '';
  cards.clear();
  renderTabs();
  document.body.classList.toggle('is-editing', !!state.editingId);
  if (activeTab === 'study') {
    renderStudy(list);
    drawAllStaves();
    return;
  }
  if (activeTab === 'theory') {
    renderTheory(list);
    return;
  }
  if (activeTab === 'ear') {
    renderEar(list, { toast });
    return;
  }
  const q = searchQuery.trim().toLowerCase();
  const inTab = state.phrases.filter((p) => categoryOf(p) === activeTab);
  const view = groupView();
  const visible = inTab.filter((p) => matches(p, q) && inView(p, view));
  const cat = CATEGORIES.find((c) => c.id === activeTab);
  if (!visible.length) {
    list.append(q
      ? h('div', { class: 'empty' }, h('p', {}, `Nothing matches “${searchQuery.trim()}”.`))
      : h('div', { class: 'empty' },
        h('p', {}, cat.empty),
        h('button', { class: 'btn primary', onclick: () => addPhrase() }, `+ ${cat.newTitle}`)));
    return;
  }
  // Pieces without a group first, then each group (and its subgroups) under its own header.
  const renderNode = (node, depth) => {
    for (const p of node.items) {
      const card = buildCard(p);
      if (depth) card.style.setProperty('--depth', depth);
      list.append(card);
    }
    for (const child of node.children.values()) {
      const key = `${activeTab}:${child.path}`;
      // The group picked in the picker (and the groups around it) is always open.
      const isOpen = q || !collapsed.has(key) || (view && view !== NO_GROUP && (view === child.path || view.startsWith(child.path + GROUP_SEP)));
      list.append(groupHeader(child, depth, isOpen, () => toggleGroup(key), cat));
      if (isOpen) renderNode(child, depth + 1);
    }
  };
  renderNode(groupTree(visible), 0);
  drawAllStaves();
}

// Groups can hold subgroups: a lick's group is a path like "Minor 251 › Bebop".
const GROUP_SEP = ' › ';
const groupParts = (g) => (g ? g.split(GROUP_SEP) : []);
const cleanGroupName = (name) => name.replace(/›/g, '-').trim();

function groupTree(phrases) {
  const root = { path: '', name: '', items: [], children: new Map(), count: 0 };
  for (const p of phrases) {
    let node = root;
    node.count++;
    for (const part of groupParts(p.group)) {
      if (!node.children.has(part)) {
        const path = node.path ? node.path + GROUP_SEP + part : part;
        node.children.set(part, { path, name: part, items: [], children: new Map(), count: 0 });
      }
      node = node.children.get(part);
      node.count++;
    }
    node.items.push(p);
  }
  return root;
}

// Every group and subgroup of a tab, parents before children.
function groupPaths(category) {
  const out = [];
  const walk = (node) => { for (const c of node.children.values()) { out.push(c.path); walk(c); } };
  walk(groupTree(state.phrases.filter((x) => categoryOf(x) === category)));
  return out;
}

function groupHeader(node, depth, isOpen, onToggle, cat) {
  const kind = cat.newTitle.replace('New ', '');
  const menu = h('details', { class: 'menu group-menu' },
    h('summary', { 'aria-label': `${node.name} options`, title: 'Group options' }, '⋯'));
  const item = (label, fn) => h('button', { onclick: () => { menu.open = false; fn(); } }, label);
  menu.append(h('div', { class: 'menu-items' },
    item('Show only this group', () => setGroupView(node.path)),
    item(`New ${kind} here`, () => addPhrase(node.path)),
    item('New subgroup…', () => {
      const name = prompt(`Name of the new subgroup inside “${node.name}”:`, '');
      if (name && cleanGroupName(name)) addPhrase(node.path + GROUP_SEP + cleanGroupName(name));
    }),
    item('Rename…', () => renameGroup(node.path))));
  return h('div', { class: 'group-head', style: `--depth:${depth}` },
    h('button', { class: 'group-toggle' + (depth ? ' sub' : ''), 'aria-expanded': isOpen ? 'true' : 'false', onclick: onToggle, dir: 'auto' },
      h('span', { class: 'group-caret' }, isOpen ? '▾' : '▸'), node.name, h('span', { class: 'tab-count' }, String(node.count))),
    h('button', { class: 'group-add', title: `New ${kind} in “${node.name}”`, 'aria-label': `Add to ${node.name}`, onclick: () => addPhrase(node.path) }, '+'),
    menu);
}

function renameGroup(path) {
  const parts = groupParts(path);
  const old = parts[parts.length - 1];
  const name = prompt(`Rename “${old}” to:`, old);
  if (!name || !cleanGroupName(name) || cleanGroupName(name) === old) return;
  const renamed = [...parts.slice(0, -1), cleanGroupName(name)].join(GROUP_SEP);
  let n = 0;
  for (const p of state.phrases) {
    if (categoryOf(p) !== activeTab || !p.group) continue;
    if (p.group === path) { p.group = renamed; n++; }
    else if (p.group.startsWith(path + GROUP_SEP)) { p.group = renamed + p.group.slice(path.length); n++; }
  }
  // Keep collapsed groups collapsed under their new name.
  const prefix = `${activeTab}:${path}`;
  collapsed = new Set([...collapsed].map((k) => (k === prefix || k.startsWith(prefix + GROUP_SEP) ? `${activeTab}:${renamed}${k.slice(prefix.length)}` : k)));
  try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed])); } catch (e) { /* ignore */ }
  save();
  renderAll();
  toast(`Renamed to “${cleanGroupName(name)}” (${n} item${n === 1 ? '' : 's'}).`);
}

// Group dialog: pick an existing group of this tab, type a new one, or none.
function openGroupDialog(id) {
  const p = byId(id);
  if (!p) return;
  const existing = groupPaths(categoryOf(p));
  const back = h('div', { class: 'modal-backdrop', onclick: (e) => { if (e.target === back) back.remove(); } });
  const setGroup = (g) => {
    p.group = g || undefined;
    if (!g) delete p.group;
    save();
    back.remove();
    renderAll();
    toast(g ? `Added to “${g}”.` : 'Removed from its group.');
  };
  const input = h('input', { class: 'token-input', placeholder: 'New group name, e.g. Minor 251', dir: 'auto', maxlength: 60 });
  // A new group can go inside an existing one (a subgroup).
  const parent = h('select', { class: 'group-parent', 'aria-label': 'Inside' },
    h('option', { value: '' }, 'Top level'),
    ...existing.map((g) => h('option', { value: g, selected: p.group === g }, `Inside: ${g}`)));
  const create = () => {
    const name = cleanGroupName(input.value);
    if (name) setGroup(parent.value ? parent.value + GROUP_SEP + name : name);
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') create(); });
  back.append(h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Group' },
    h('button', { class: 'modal-close', 'aria-label': 'Close', onclick: () => back.remove() }, '×'),
    h('h2', {}, 'Group'),
    h('p', { dir: 'auto' }, `Put “${p.title}” in a group:`),
    existing.length ? h('div', { class: 'group-choices tree' }, existing.map((g) => h('button', {
      class: 'btn' + (p.group === g ? ' primary' : ''), dir: 'auto', style: `--depth:${groupParts(g).length - 1}`, onclick: () => setGroup(g),
    }, groupParts(g).pop()))) : null,
    h('p', { class: 'muted' }, 'Or make a new group:'),
    existing.length ? parent : null,
    h('div', { class: 'token-row' }, input, h('button', { class: 'btn primary', onclick: create }, 'Add')),
    p.group ? h('div', { class: 'modal-actions' }, h('button', { class: 'btn danger-btn', onclick: () => setGroup(null) }, 'Remove from group')) : null));
  document.body.append(back);
  if (!existing.length) input.focus();
}

function rebuildCard(id) {
  const old = cards.get(id);
  const p = byId(id);
  if (p && !old && categoryOf(p) !== activeTab) return; // not on this tab
  if (!old || !p) return renderAll();
  const card = buildCard(p);
  old.el.replaceWith(card);
  // Keep a "12 keys" transposition and its badge while playback continues.
  const ref = cards.get(id);
  if (ref && player.currentId === id && old.override) ref.override = old.override;
  if (ref && player.currentId === id && !old.passBadge.hidden) {
    ref.passBadge.hidden = false;
    ref.passBadge.textContent = old.passBadge.textContent;
  }
  drawStave(id);
}

function buildCard(p) {
  const isEditing = state.editingId === p.id;
  const ref = { id: p.id };

  const playBtn = h('button', {
    class: 'play', 'aria-label': 'Play / pause', title: 'Play / pause',
    onclick: () => togglePlay(p.id),
  });
  const playing = player.currentId === p.id ? player.state : 'stopped';
  setPlayIcon(playBtn, playing);

  const title = h('input', {
    class: 'title', value: p.title, 'aria-label': 'Name', maxlength: 80, dir: 'auto',
    oninput: (e) => { p.title = e.target.value; save(); },
  });

  const editBtn = h('button', {
    class: 'btn' + (isEditing ? ' primary' : ''),
    onclick: () => setEditing(isEditing ? null : p.id),
  }, isEditing ? 'Done' : 'Edit');

  const menu = h('details', { class: 'menu' },
    h('summary', { 'aria-label': 'More actions', title: 'More' }, '⋯'),
    h('div', { class: 'menu-items' },
      h('button', { onclick: () => duplicatePhrase(p.id) }, 'Duplicate'),
      h('button', { onclick: () => openGroupDialog(p.id) }, p.group ? `Group: ${p.group}…` : 'Group…'),
      h('button', { onclick: () => copyAllBars(p.id) }, 'Copy all bars'),
      h('button', { onclick: () => pasteIntoLick(p.id) }, 'Paste copied bars'),
      h('button', { onclick: () => newLickFrom(clipboard()) }, 'New lick from copied'),
      h('button', { onclick: () => movePhrase(p.id, -1) }, 'Move up'),
      h('button', { onclick: () => movePhrase(p.id, 1) }, 'Move down'),
      ...CATEGORIES.filter((c) => c.id !== categoryOf(p) && !c.pages).map((c) => h('button', { onclick: () => moveToCategory(p.id, c.id) }, `Move to ${c.label}`)),
      h('button', { class: 'danger', onclick: () => deletePhrase(p.id) }, 'Delete')));

  const keySel = h('select', {
    'aria-label': 'Key signature',
    onchange: (e) => changeKey(p, e.target.value),
  }, KEY_SIGS.map((k) => h('option', { value: k.key, selected: k.key === p.keySig }, k.label)));

  const tempo = h('input', {
    type: 'number', min: 40, max: 360, step: 1, value: p.tempo, 'aria-label': 'Tempo (BPM)',
    onchange: (e) => {
      const v = Math.max(40, Math.min(360, parseInt(e.target.value, 10) || 160));
      p.tempo = v; e.target.value = v; save(); restartIfPlaying(p.id);
    },
  });

  // Segmented control (one of several options).
  const seg = (label, options, get, set) => h('div', { class: 'seg', role: 'group', 'aria-label': label },
    options.map(([value, text]) => h('button', {
      class: get() === value ? 'on' : '',
      'aria-pressed': get() === value ? 'true' : 'false',
      onclick: (e) => {
        set(value); save();
        e.currentTarget.parentElement.querySelectorAll('button').forEach((b) => {
          const on = b === e.currentTarget;
          b.classList.toggle('on', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        restartIfPlaying(p.id);
      },
    }, text)));

  const sound = seg('Instrument', [['piano', 'Piano'], ['guitar', 'Guitar']],
    () => p.instrument, (v) => { p.instrument = v; warmUp(v); });
  const style = seg('Style', STYLES.map((st) => [st.id, st.label]),
    () => p.style || 'swing', (v) => { p.style = v; });

  const practiceSeg = seg('Practice', [['off', 'Normal'], ['keys', '12 keys'], ['speed', `Speed up`]],
    () => p.practice || 'off', (v) => { p.practice = v; });

  const chordsSeg = seg('Chords', [['held', 'Held'], ['comp', 'Comping'], ['off', 'Off']],
    () => p.chords || 'comp', (v) => { p.chords = v; });

  // Checkbox; `def` is the value when the lick doesn't have the setting yet.
  const check = (label, prop, def = false) => h('label', { class: 'check' },
    h('input', {
      type: 'checkbox', checked: p[prop] === undefined ? def : !!p[prop],
      onchange: (e) => { p[prop] = e.target.checked; save(); restartIfPlaying(p.id); },
    }), label);

  const settings = h('div', { class: 'settings' },
    h('label', { class: 'field' }, h('span', {}, 'Key'), keySel),
    h('label', { class: 'field' }, h('span', {}, 'Tempo'), tempo, h('span', { class: 'unit' }, 'bpm')),
    sound,
    style,
    h('div', { class: 'field' }, h('span', {}, 'Chords'), chordsSeg),
    h('div', { class: 'checks' },
      h('span', { class: 'checks-label' }, 'Band'),
      check('Bass', 'bass', true),
      check('Drums', 'drums', true)),
    h('div', { class: 'field' }, h('span', {}, 'Practice'), practiceSeg,
      h('label', { class: 'switch practice-m1', title: 'Minus 1: the band plays the changes without the melody, so you play the line yourself (works with 12 keys and Speed up)' },
        h('input', {
          type: 'checkbox', checked: p.melody === false,
          onchange: (e) => { p.melody = !e.target.checked; save(); restartIfPlaying(p.id); },
        }),
        h('span', { class: 'slider' }), 'Minus 1')),
    h('div', { class: 'checks' },
      check('Count-in', 'countIn'),
      check('Loop', 'loop'),
      h('label', { class: 'check' },
        h('input', {
          type: 'checkbox', checked: p.degrees !== false,
          onchange: (e) => { p.degrees = e.target.checked; save(); drawStave(p.id); },
        }), 'Degrees'),
      h('label', { class: 'check', title: 'Colour each note by what it does, with a scorecard; while writing, a "What next?" coach' },
        h('input', {
          type: 'checkbox', checked: !!p.analyse,
          onchange: (e) => { p.analyse = e.target.checked; save(); drawStave(p.id); },
        }), 'Analyse')));

  const host = h('div', { class: 'stave-host' + (isEditing ? ' editing' : '') + (isEditing && state.mode === 'select' ? ' select-mode' : '') });
  const notes = h('textarea', {
    class: 'notes', rows: 2, dir: 'auto', placeholder: 'Words about this lick: where it\'s from, how to use it…',
    oninput: (e) => { p.text = e.target.value; save(); autoGrow(e.target); },
  });
  notes.value = p.text || '';
  requestAnimationFrame(() => autoGrow(notes));

  // Close the ⋯ menu after choosing an item.
  menu.addEventListener('click', (e) => { if (e.target.closest('.menu-items button')) menu.removeAttribute('open'); });
  const passBadge = h('span', { class: 'pass-badge', hidden: true });
  // Minus 1 tracks: record yourself playing along.
  const canRecord = categoryOf(p) === 'minus1';
  const recBtn = canRecord ? h('button', { class: 'rec-btn', title: 'Record yourself playing along', onclick: () => toggleRecord(p.id) }, '● Rec') : null;
  const calBtn = canRecord ? h('button', { class: 'cal-btn', title: 'Calibrate: measure this device\'s microphone delay so your playing lines up with the track', 'aria-label': 'Calibrate recording timing', onclick: () => runCalibration(p.id) }, '⏱') : null;
  const takeHost = canRecord ? h('div', { class: 'take-host' }) : null;
  const analysisEl = h('div', { class: 'analysis' });
  const coachEl = h('div', { class: 'coach-host' });
  const card = h('article', { class: 'lick' + (isEditing ? ' is-editing' : ''), 'data-id': p.id },
    h('header', { class: 'lick-head' }, playBtn, title, passBadge, recBtn, calBtn, editBtn, menu),
    settings,
    isEditing ? buildToolbar(p) : null,
    analysisEl,
    host,
    coachEl,
    isEditing ? h('p', { class: 'hint' }, hintText()) : null,
    takeHost,
    notes);

  if (isEditing) attachStaveEvents(p, host);
  else host.addEventListener('dblclick', () => setEditing(p.id));

  Object.assign(ref, { el: card, host, playBtn, passBadge, recBtn, takeHost, analysisEl, coachEl, layout: null, override: null });
  cards.set(p.id, ref);
  if (canRecord) queueMicrotask(() => { updateRecUI(p.id); if (takes.has(p.id)) renderTake(p.id); });
  return card;
}

function autoGrow(t) {
  t.style.height = 'auto';
  t.style.height = Math.max(52, t.scrollHeight + 2) + 'px';
}

function hintText() {
  const touch = matchMedia('(pointer: coarse)').matches;
  if (state.mode === 'select') {
    return touch
      ? 'Select mode: tap the first note, then the last note, to select the notes between (or press and hold, then slide). Tap an empty bar to pick the whole bar. A menu with Copy and Paste opens each time.'
      : 'Select mode: click the first note, then the last note, to select the notes between (or drag across them). Click an empty bar to pick the whole bar. A menu with Copy and Paste opens each time.';
  }
  return touch
    ? 'Tap the staff to add a note (tap an empty spot to put it on that beat), tap a note to select it, drag a selected note up/down to change its pitch, tap above the staff for a chord.'
    : 'Click the staff to add a note · click above it for a chord · Shift+click to select a range · keys: A–G notes, ↑↓ pitch, Shift+↑↓ octave, 1–5 length, . dot, / triplet, R rest, T tie, ⌫ delete, Ctrl+C/V/D copy/paste/duplicate, Space play.';
}

function buildToolbar(p) {
  const tb = h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': 'Note tools' });
  const group = (...items) => h('div', { class: 'tb-group' }, ...items);
  const sel = selectedNote();

  const curDur = sel ? sel.dur : state.tool.dur;
  const durBtns = DURATIONS.map((d, k) => h('button', {
    class: 'tb' + (curDur === d ? ' on' : ''), title: `${DUR_NAMES[d]} (${k + 1})`, 'aria-label': DUR_NAMES[d],
    html: durIcon(d), onclick: () => setDuration(d),
  }));
  const curDots = sel ? sel.dots : state.tool.dots;
  const dotBtn = h('button', { class: 'tb' + (curDots ? ' on' : ''), title: 'Dotted (.)', onclick: toggleDot }, '•');
  const curTrip = state.tool.trip;
  const tripBtn = h('button', {
    class: 'tb' + (curTrip ? ' on' : ''), title: 'Enter triplets (/)', 'aria-label': 'Triplets', onclick: toggleTrip,
    html: '<svg viewBox="0 0 26 20" class="trip-icon" aria-hidden="true"><path d="M2 9V4h22v5" fill="none" stroke="currentColor" stroke-width="1.6"/><text x="13" y="19" text-anchor="middle" font-size="11" font-weight="700" fill="currentColor" font-family="DM Sans, sans-serif">3</text></svg>',
  });
  const restBtn = h('button', {
    class: 'tb wide' + (sel && sel.rest ? ' on' : ''), title: sel ? 'Make rest / note (R)' : 'Add a rest (R)', onclick: toggleRest,
  }, sel && sel.rest ? 'Note' : 'Rest');

  const accBtn = (alter, label, title) => h('button', {
    class: 'tb' + (sel && !sel.rest && sel.alter === alter ? ' on' : ''), title, disabled: !sel || sel.rest,
    onclick: () => setAlter(alter),
  }, label);
  const tieBtn = h('button', {
    class: 'tb' + (sel && sel.tie ? ' on' : ''), title: 'Tie to next note (T)', disabled: !sel || sel.rest,
    onclick: toggleTie, html: '<svg viewBox="0 0 24 14" class="tie-icon" aria-hidden="true"><path d="M2 4c5 8 15 8 20 0" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  });

  const range = state.selEnd ? selectedRange().length : 0;
  const hasSel = !!sel;
  const status = range ? `${range} notes` : sel ? (sel.rest ? 'Rest' : pitchLabel(sel)) : '';
  const row = (cls, ...groups) => h('div', { class: `tb-row ${cls}` }, ...groups);

  const upBtn = h('button', { class: 'tb', title: range ? 'Up a semitone (↑)' : 'Pitch up (↑)', disabled: !sel || (!range && sel.rest), onclick: () => movePitch(1) }, '▲');
  const downBtn = h('button', { class: 'tb', title: range ? 'Down a semitone (↓)' : 'Pitch down (↓)', disabled: !sel || (!range && sel.rest), onclick: () => movePitch(-1) }, '▼');
  const delBtn = h('button', { class: 'tb danger', title: 'Delete (Backspace)', disabled: !hasSel, onclick: deleteSelected, html: '<svg viewBox="0 0 24 24" aria-hidden="true" class="del-icon"><path d="M9 4h6M5 7h14M7 7l1 13h8l1-13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>' });
  const undoBtn = h('button', { class: 'tb', title: 'Undo (Ctrl+Z)', disabled: !state.undo.length, onclick: undo }, '↶');
  const wide = (label, title, onclick, disabled = false, on = false) => h('button', { class: 'tb wide' + (on ? ' on' : ''), title, disabled, onclick }, label);

  const modeSeg = h('div', { class: 'seg seg-small mode-seg', role: 'group', 'aria-label': 'Mode' },
    h('button', { class: state.mode === 'write' ? 'on' : '', title: 'Write notes', onclick: () => setMode('write') }, '✎ Write'),
    h('button', { class: state.mode === 'select' ? 'on' : '', title: 'Select notes or bars to copy and paste', onclick: () => setMode('select') }, '⬚ Select'));

  tb.append(
    row('tb-row-notes',
      group(modeSeg),
      group(...durBtns, dotBtn, tripBtn, restBtn),
      h('span', { class: 'tb-status' }, status)),
    row('tb-row-pitch',
      group(accBtn(-1, '♭', 'Flat (-)'), accBtn(0, '♮', 'Natural (N)'), accBtn(1, '♯', 'Sharp (+)'), tieBtn),
      group(upBtn, downBtn),
      group(delBtn, undoBtn)),
    row('tb-row-more',
      group(
        h('button', { class: 'tb', title: 'Previous note (←)', onclick: () => moveSel(-1) }, '◀'),
        h('button', { class: 'tb', title: 'Next note (→)', onclick: () => moveSel(1) }, '▶')),
      state.mode === 'write'
        ? group(
          h('div', { class: 'seg seg-small', role: 'group', 'aria-label': 'Tap mode' },
            h('button', { class: state.replace ? '' : 'on', title: 'Tapping inserts a note', onclick: () => { state.replace = false; refreshToolbar(); } }, 'Insert'),
            h('button', { class: state.replace ? 'on' : '', title: 'Tapping overwrites what is there', onclick: () => { state.replace = true; refreshToolbar(); } }, 'Replace')))
        : group(
          wide('Select all', 'Select every bar', selectAllBars),
          wide('Menu', 'Copy / paste options for the selection', () => openSelMenuNear(p), !state.area)),
      group(
        wide('8va ▲', 'Octave up (Shift+↑)', () => shiftOctave(1), !hasSel),
        wide('8va ▼', 'Octave down (Shift+↓)', () => shiftOctave(-1), !hasSel),
        wide('½ ▲', 'Up a semitone', () => shiftSemitone(1), !hasSel),
        wide('½ ▼', 'Down a semitone', () => shiftSemitone(-1), !hasSel)),
      group(
        h('span', { class: 'tb-label' }, 'Bars'),
        h('button', { class: 'tb', title: 'Remove last bar', disabled: p.measures.length <= 1, onclick: () => changeMeasures(-1) }, '−'),
        h('span', { class: 'tb-count' }, String(p.measures.length)),
        h('button', { class: 'tb', title: 'Add a bar', disabled: p.measures.length >= MAX_MEASURES, onclick: () => changeMeasures(1) }, '+'))));
  return tb;
}

function refreshToolbar() {
  const p = editing();
  if (!p) return;
  const ref = cards.get(p.id);
  const old = ref && $('.toolbar', ref.el);
  if (old) old.replaceWith(buildToolbar(p));
  const hint = ref && $('.hint', ref.el);
  if (hint) hint.textContent = hintText();
  if (ref) ref.host.classList.toggle('select-mode', state.mode === 'select');
}

// ---------------------------------------------------------------- staves

function drawStave(id) {
  const ref = cards.get(id);
  const p = byId(id);
  if (!ref || !p) return;
  const isEditing = state.editingId === id;
  let analysis = null;
  try { analysis = p.analyse ? analysePhrase(ref.override || p) : null; } catch (e) { console.error(e); }
  try {
    ref.layout = renderPhrase(ref.host, ref.override || p, {
      width: ref.host.clientWidth,
      editing: isEditing,
      degrees: p.degrees !== false,
      selected: isEditing ? selectedSet() : null,
      analysis,
    });
  } catch (e) {
    console.error(e);
    ref.host.innerHTML = '<p class="error">Could not draw this lick.</p>';
    ref.layout = null;
  }
  if (isEditing) {
    const ghost = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    ghost.setAttribute('class', 'ghost');
    ref.layout && ref.layout.svg.appendChild(ghost);
    if (ref.layout && state.mode === 'select' && state.area && !ref.override) drawSelArea(ref.layout, p);
  }
  renderScorecard(ref, analysis);
  renderCoach(ref, p, isEditing);
}

// ---------------------------------------------------------------- analyse: scorecard & coach

function renderScorecard(ref, analysis) {
  if (!ref.analysisEl) return;
  if (!analysis) return ref.analysisEl.replaceChildren();
  const s = analysis.stats;
  const item = (label, value, title) => h('span', { class: 'sc-item', title }, h('b', {}, value), ` ${label}`);
  const tens = Object.entries(s.tensions).map(([k, v]) => (v > 1 ? `${k}×${v}` : k)).join(' ');
  ref.analysisEl.replaceChildren(
    h('div', { class: 'sc-row' },
      s.beatPct === null ? null : item('chord tones on the beat', `${s.beatPct}%`, 'Of the notes struck on beats 1–4, how many are 1, 3, 5 or 7 of the chord. Bebop lines are usually high.'),
      item(s.approaches === 1 ? 'chromatic approach' : 'chromatic approaches', s.approaches, 'A half step into a chord tone'),
      item(s.enclosures === 1 ? 'enclosure' : 'enclosures', s.enclosures, 'Notes above and below a chord tone, then the chord tone'),
      s.guide.total ? item('chord changes reached by a guide tone (3rd/7th) by step', `${s.guide.ok}/${s.guide.total}`, 'At each chord change, does the 3rd or 7th of the new chord arrive by a step?') : null,
      s.anticipations ? item(s.anticipations === 1 ? 'anticipation' : 'anticipations', s.anticipations, 'A note of the next chord played an 8th early and held over the change (→)') : null,
      tens ? item('on dominants', tens, 'Tension notes played over 7 chords') : null,
      s.starts ? item('phrases start off the beat', `${s.offStarts}/${s.starts}`, 'Jazz phrases often begin on an "and"') : null),
    h('div', { class: 'sc-legend' },
      theoryLink('lines'),
      ...Object.values(ROLES).map((r) => h('span', { class: 'sc-key' }, h('i', { style: `background:${r.color}` }), r.label)),
      h('span', { class: 'sc-key' }, h('i', { class: 'arrow' }, '→'), 'Anticipation')));
}

function renderCoach(ref, p, isEditing) {
  if (!ref.coachEl) return;
  const sel = isEditing && p.analyse && state.mode === 'write' && state.sel && !state.selEnd && !ref.override ? selectedNote() : null;
  if (!sel || sel.rest) {
    ref.coachEl.replaceChildren(isEditing && p.analyse ? h('p', { class: 'coach-hint' }, '💡 Select a note to see ways to continue the line into the next chord.') : '');
    return;
  }
  let ahead = 'next';
  try { ahead = localStorage.getItem(AHEAD_KEY) || 'next'; } catch (e) { /* ignore */ }
  if (!LOOK_AHEAD.some((x) => x.id === ahead)) ahead = 'next';
  let c = null;
  try { c = coach(p, state.sel.m, state.sel.i, ahead); } catch (e) { console.error(e); }
  if (!c) return ref.coachEl.replaceChildren();
  const chordName = (ch) => chordText(ch);
  const aheadSeg = h('div', { class: 'seg seg-small coach-ahead', role: 'group', 'aria-label': 'Look ahead' },
    ...LOOK_AHEAD.map((x) => h('button', {
      class: x.id === ahead ? 'on' : '',
      onclick: () => { try { localStorage.setItem(AHEAD_KEY, x.id); } catch (e) { /* ignore */ } renderCoach(ref, p, isEditing); },
    }, x.label)));
  let plan;
  if (c.noChange) plan = `No chord change ahead: keep the line in ${c.scaleName} and aim chord tones at the beats.`;
  else if (c.next) plan = `${chordName(c.next.chord)} ${c.next.wrap ? 'comes round again at' : 'arrives at'} ${c.next.slot}: ${c.next.slots === 0 ? 'right after this note' : `${c.next.slots} eighth${c.next.slots === 1 ? '' : 's'} to fill`}.`;
  else plan = `Whole lines through ${c.route.map((r) => chordName(r.chord) + (r.wrap ? ' (bar 1 again)' : '')).join(' → ')}${c.resolution ? ' (the resolution)' : ''}, landing on a chord tone at every change.`;
  const head = h('div', { class: 'coach-head' },
    h('div', { class: 'coach-top' }, h('b', {}, 'What next?'), theoryLink('guide'), h('span', { class: 'muted' }, 'Look ahead:'), aheadSeg),
    h('div', {}, `After ${c.note.name} (the ${c.note.degree} of ${chordName(c.note.chord)}), ${c.note.slot}. `, plan));
  const cards = c.options.map((o) => {
    const seq = h('div', { class: 'coach-seq' },
      ...o.notes.map((n) => h('span', { class: 'cn' }, noteName(n))),
      h('span', { class: 'cn-arrow' }, '→'),
      h('span', { class: 'cn land' + (o.land.strong ? ' strong' : ' weak') }, `${noteName(o.land)} `, h('small', {}, o.land.degree)));
    const topic = { run: 'scales', fix: 'jazzscales', approach: 'lines', enclosure: 'lines', guide: 'guide', scale: 'jazzscales' }[o.kind] || 'lines';
    return h('div', { class: 'coach-opt' },
      h('div', { class: 'coach-title' }, o.title, ' ', theoryLink(topic)),
      seq,
      h('p', { class: 'coach-why' }, o.why),
      o.steps ? h('ol', { class: 'coach-steps' }, ...o.steps.map((st) => h('li', {}, st))) : null,
      h('div', { class: 'coach-btns' },
        h('button', { class: 'btn', onclick: () => hearLine(p, [sel, ...o.notes, o.land], c.note) }, '▶ Hear'),
        h('button', { class: 'btn primary', onclick: () => insertLine(p, c.insertAfter, o) }, 'Insert')));
  });
  ref.coachEl.replaceChildren(h('div', { class: 'coach' }, head, cards.length ? h('div', { class: 'coach-opts' }, ...cards) : null,
    c.noChange ? null : buildGenerator(ref, p, isEditing, ahead, sel)));
}

// ---------------------------------------------------------------- bebop line generator

const GEN_KEY = 'jazzlicks.genSettings';
let genSeed = 1;
function genSettings() {
  try { return { ...GEN_DEFAULTS, ...(JSON.parse(localStorage.getItem(GEN_KEY)) || {}) }; } catch (e) { return { ...GEN_DEFAULTS }; }
}
function setGen(patch) {
  const next = { ...genSettings(), ...patch };
  try { localStorage.setItem(GEN_KEY, JSON.stringify(next)); } catch (e) { /* ignore */ }
}
const GEN_TAGS = {
  arp: { label: 'arpeggio', color: '#2b8a3e' },
  scale: { label: 'scale', color: '#5c6670' },
  chrom: { label: 'chromatic', color: '#e67700' },
  approach: { label: 'approach', color: '#e67700' },
  enclosure: { label: 'enclosure', color: '#d6336c' },
  target: { label: 'target', color: '#2b8a3e' },
  leap: { label: 'leap', color: '#1c7ed6' },
  dat: { label: 'doo-dat', color: '#7048e8' },
};

function buildGenerator(ref, p, isEditing, ahead, sel) {
  const S = genSettings();
  const rerender = () => renderCoach(ref, p, isEditing);
  const seg = (options, value, key) => h('div', { class: 'seg seg-small' },
    ...options.map(([id, label]) => h('button', { class: id === value ? 'on' : '', onclick: () => { setGen({ [key]: id }); rerender(); } }, label)));
  const num = (key, value) => {
    const input = h('input', { type: 'number', min: 2, max: 8, value, class: 'gen-num', 'aria-label': key });
    input.addEventListener('change', () => {
      const v = Math.max(2, Math.min(8, Number(input.value) || 2));
      const patch = { [key]: v };
      if (key === 'turnMin' && v > S.turnMax) patch.turnMax = v;
      if (key === 'turnMax' && v < S.turnMin) patch.turnMin = v;
      setGen(patch);
      rerender();
    });
    return input;
  };
  const toggle = (key, label, title) => h('label', { class: 'switch', title },
    h('input', { type: 'checkbox', checked: !!S[key], onchange: (e) => { setGen({ [key]: e.target.checked }); rerender(); } }),
    h('span', { class: 'slider' }), label);
  const durSelect = (key, value) => {
    const sel = h('select', { class: 'gen-dur', disabled: !S.durations, 'aria-label': key === 'durMin' ? 'Shortest note' : 'Longest note' },
      ...DUR_STEPS.map((d) => h('option', { value: d.id, selected: d.id === value }, d.label)));
    sel.addEventListener('change', () => {
      const ids = DUR_STEPS.map((d) => d.id);
      const patch = { [key]: sel.value };
      // Keep shortest ≤ longest.
      if (key === 'durMin' && ids.indexOf(sel.value) > ids.indexOf(S.durMax)) patch.durMax = sel.value;
      if (key === 'durMax' && ids.indexOf(sel.value) < ids.indexOf(S.durMin)) patch.durMin = sel.value;
      setGen(patch);
      rerender();
    });
    return sel;
  };
  let line = null;
  try { line = generateLine(p, state.sel.m, state.sel.i, ahead, S, genSeed); } catch (e) { console.error(e); }
  const atT = h('input', { type: 'checkbox', checked: S.atTargets, onchange: (e) => { setGen({ atTargets: e.target.checked }); rerender(); } });
  const controls = h('div', { class: 'gen-ctls' },
    h('label', { class: 'gen-ctl' }, h('span', {}, 'Shape ', theoryLink('lines')),
      seg([['arpUp', 'Arpeggio ↑ scale ↓'], ['scaleUp', 'Scale ↑ arpeggio ↓'], ['mixed', 'Mixed']], S.shape, 'shape')),
    h('div', { class: 'gen-ctl' }, h('span', {}, 'Turn after ', theoryLink('lines')), num('turnMin', S.turnMin), '–', num('turnMax', S.turnMax), 'notes',
      h('label', { class: 'check' }, atT, 'or at targets')),
    h('label', { class: 'gen-ctl' }, h('span', {}, 'Chromatic ', theoryLink('jazzscales')), seg([['low', 'Low'], ['med', 'Medium'], ['high', 'High']], S.chrom, 'chrom')),
    h('label', { class: 'gen-ctl' }, h('span', {}, 'Into changes ', theoryLink('lines')),
      seg([['approach', 'Approach'], ['enclosure', 'Enclosure'], ['mix', 'Mix'], ['plain', 'Plain']], S.into, 'into')),
    h('div', { class: 'gen-ctl' }, h('span', {}, 'Add ', theoryLink('rhythm')),
      toggle('breaks', 'Breaks', 'Rests that end a phrase; the next one often comes in on an "and"'),
      h('div', { class: 'seg seg-small gen-level' + (S.breaks ? '' : ' off'), role: 'group', 'aria-label': 'How many breaks', title: '1 = a few short breaks … 4 = the most and longest breaks, with short phrases' },
        ...[1, 2, 3, 4].map((lv) => h('button', { class: S.breakLevel === lv ? 'on' : '', disabled: !S.breaks, onclick: () => { setGen({ breakLevel: lv }); rerender(); } }, String(lv)))),
      toggle('dooDat', 'Doo-dat', 'End phrases with a "doo-dat": a short chord tone a 4th–6th below, then the break (needs Breaks on)'),
      toggle('leaps', 'Leaps', 'Now and then a jump of a 6th to an octave to a chord tone, answered by turning back'),
      toggle('rhythm', 'Rhythm', 'Triplet turns on the beat, and anticipated landings (struck an 8th early, tied over the change)')),
    h('div', { class: 'gen-ctl' }, h('span', {}, 'Note lengths ', theoryLink('time')),
      toggle('durations', 'Durations', 'Mix note lengths within the range, the way bebop uses them (off = all 8ths)'),
      h('span', { class: S.durations ? '' : 'muted' }, 'from'), durSelect('durMin', S.durMin), h('span', { class: S.durations ? '' : 'muted' }, 'to'), durSelect('durMax', S.durMax)));
  const body = line
    ? h('div', { class: 'gen-line' },
      h('div', { class: 'coach-seq' },
        ...line.notes.map((n) => (n.rest
          ? h('span', { class: 'cn rest', title: n.dur === 'q' ? 'quarter rest' : '8th rest' }, n.dur === 'q' ? '𝄽' : '𝄾')
          : h('span', {
            class: `cn${n.trip ? ' trip' : ''}${n.dur === '16' ? ' s16' : ''}${n.dur === 'q' || n.dur === 'h' ? ' q' : ''}`,
            style: `border-color:${GEN_TAGS[n.tag].color};color:${GEN_TAGS[n.tag].color}`,
            title: `${GEN_TAGS[n.tag].label}${n.trip ? ', triplet' : n.dur === '16' ? ', 16th' : n.dur === 'h' ? ', half note' : n.dur === 'q' ? (n.dots ? ', dotted quarter' : ', quarter') : ''}${n.antic ? ', anticipation (tied over the change)' : ''}`,
          }, noteName(n), n.trip ? h('sup', {}, '3') : null,
          n.dur === 'q' ? h('sup', {}, n.dots ? '♩.' : '♩') : null, n.dur === 'h' ? h('sup', {}, '𝅗𝅥') : null,
          n.tie ? h('span', { class: 'tie' }, '‿') : null))),
        h('span', { class: 'cn-arrow' }, '→'),
        h('span', { class: 'cn land strong' }, `${noteName(line.land)} `, h('small', {}, line.land.degree))),
      h('div', { class: 'sc-legend' }, ...['arp', 'scale', 'chrom', 'enclosure', 'leap', ...(S.dooDat && S.breaks ? ['dat'] : [])].map((t) => h('span', { class: 'sc-key' }, h('i', { style: `background:${GEN_TAGS[t].color}` }), GEN_TAGS[t].label)),
        h('span', { class: 'sc-key' }, '𝄾 rest · ³ triplet · small = 16th · ♩ quarter · ♩. dotted quarter · 𝅗𝅥 half · ‿ tied')),
      h('ol', { class: 'coach-steps' }, ...line.steps.map((st) => h('li', {}, st))))
    : h('p', { class: 'coach-why' }, 'No line possible from here.');
  return h('div', { class: 'gen' },
    h('div', { class: 'coach-top' }, h('b', {}, '🎷 Bebop line generator'), theoryLink('lines'),
      h('span', { class: 'muted' }, ahead === 'next' ? 'into the next chord' : `through ${line && line.route ? line.route.join(' → ') : 'the changes'}`)),
    controls,
    body,
    line ? h('div', { class: 'coach-btns' },
      h('button', { class: 'btn', onclick: () => { genSeed++; rerender(); } }, '🎲 New line'),
      h('button', { class: 'btn', onclick: () => hearLine(p, [sel, ...line.notes, line.land], coach(p, state.sel.m, state.sel.i, 'next').note) }, '▶ Hear'),
      h('button', { class: 'btn primary', onclick: () => insertLine(p, coach(p, state.sel.m, state.sel.i, 'next').insertAfter, line) }, 'Insert')) : null);
}

const AHEAD_KEY = 'jazzlicks.coachAhead';
let hearTimers = [];
// Play the selected note and the suggested 8ths after it, swung like the
// app's playback (off-beat 8ths two-thirds through the beat; straight in Bossa).
function hearLine(p, notes, at) {
  hearTimers.forEach(clearTimeout);
  const beat = 60 / (p.tempo || 160);
  const swing = p.style !== 'latin';
  const time = (tick) => {
    const b = Math.floor(tick / 24);
    let frac = (tick % 24) / 24;
    if (swing && tick % 24 === 12) frac = 2 / 3;
    return (b + frac) * beat;
  };
  // Positions of the suggested notes (they start where the selected note ends).
  const ticks = [at.tick];
  let tk = at.end;
  for (const n of notes.slice(1)) { ticks.push(tk); tk += TICKS(n); }
  const busyBeats = new Set(); // beats with 16ths or triplets play straight
  notes.forEach((n, k) => { if (k && (n.dur === '16' || n.trip)) busyBeats.add(Math.floor(ticks[k] / 24)); });
  const time2 = (tick) => (busyBeats.has(Math.floor(tick / 24)) ? (tick / 24) * beat : time(tick));
  const t0 = time2(ticks[0]);
  hearTimers = notes.map((n, k) => {
    if (n.rest || (k > 0 && notes[k - 1].tie && midi(notes[k - 1]) === midi(n))) return null; // rests and tied-over notes are silent
    return setTimeout(() => previewNote(midi(n), p.instrument), (time2(ticks[k]) - t0) * 1000);
  });
}

// Write the suggested 8ths (and the landing note) after the selected note.
function insertLine(p, after, option) {
  const mk = (n) => (n.rest
    ? { rest: true, dur: n.dur || '8', dots: 0, tie: false }
    : { rest: false, step: n.step, alter: n.alter, oct: n.oct, dur: n.dur || '8', dots: n.dots || 0, tie: !!n.tie, ...(n.trip ? { trip: true } : {}) });
  // Looping back to bar 1: the landing is bar 1 itself, so only the line goes in.
  const notes = option.wrap ? option.notes.map(mk) : [...option.notes.map(mk), mk(option.land)];
  if (!notes.length) return;
  if (!withOverflow(p, () => p.measures[after.m].notes.splice(after.i + 1, 0, ...notes))) return;
  const lastNote = [...notes].reverse().find((n) => !n.rest) || notes[notes.length - 1];
  selectNote(p, lastNote);
  audition(p, lastNote);
  changed(p);
}

// ---------------------------------------------------------------- select mode: highlight

// Left edge of a bar's highlight (after the clef on the first bar of a line).
function barLeft(layout, ml) {
  const firstOnLine = !layout.measures.some((o) => o.line === ml.line && o.m < ml.m);
  return firstOnLine ? ml.noteStart - 12 : ml.x0 + 2;
}

// Highlight boxes from (m0, x0) to (m1, x1), one per line of music.
function spanRects(layout, m0, x0, m1, x1) {
  const rects = [];
  for (const ml of layout.measures) {
    if (ml.m < m0 || ml.m > m1) continue;
    const l = ml.m === m0 ? x0 : barLeft(layout, ml);
    const r = ml.m === m1 ? x1 : ml.x1 - 2;
    const last = rects[rects.length - 1];
    if (last && last.line === ml.line) last.r = r;
    else rects.push({ line: ml.line, l, r, top: ml.bandTop + 4, bottom: ml.bandBottom - 2 });
  }
  return rects;
}

function paintRects(layout, rects) {
  const svg = layout.svg;
  const old = $('.sel-area', svg);
  if (old) old.remove();
  const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  g.setAttribute('class', 'sel-area');
  for (const r of rects) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    el.setAttribute('x', Math.min(r.l, r.r));
    el.setAttribute('y', r.top);
    el.setAttribute('width', Math.max(4, Math.abs(r.r - r.l)));
    el.setAttribute('height', r.bottom - r.top);
    el.setAttribute('rx', 6);
    g.appendChild(el);
  }
  svg.insertBefore(g, svg.firstChild);
}

// While dragging: the raw area between the two points.
function drawDragArea(layout, a, b) {
  const [s, t] = isBefore(a, b) ? [a, b] : [b, a];
  paintRects(layout, spanRects(layout, s.m, s.x, t.m, t.x));
}

const isBefore = (a, b) => a.m < b.m || (a.m === b.m && a.x <= b.x);

// The settled selection: whole bars, or a box around the chosen notes.
function drawSelArea(layout, p) {
  const a = state.area;
  if (a.whole) {
    const first = layout.measures.find((ml) => ml.m === a.m0);
    const last = layout.measures.find((ml) => ml.m === a.m1);
    if (first && last) paintRects(layout, spanRects(layout, a.m0, barLeft(layout, first), a.m1, last.x1 - 2));
    return;
  }
  const set = selectedSet();
  const xs = layout.notes.filter((nt) => !nt.pad && set.has(`${nt.m}:${nt.i}`));
  if (!xs.length) return;
  paintRects(layout, spanRects(layout, xs[0].m, xs[0].x - 12, xs[xs.length - 1].m, xs[xs.length - 1].x + 12));
}

function drawAllStaves() {
  for (const id of cards.keys()) drawStave(id);
}

function svgPoint(layout, e) {
  const r = layout.svg.getBoundingClientRect();
  return { x: (e.clientX - r.left) / layout.scale, y: (e.clientY - r.top) / layout.scale + layout.offsetY };
}

function attachStaveEvents(p, host) {
  host.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || gesture) return;
    const ref = cards.get(p.id);
    if (!ref || !ref.layout) return;
    const { x, y } = svgPoint(ref.layout, e);
    const g = $('.ghost', ref.layout.svg);
    if (!g) return;
    const hit = hitTest(ref.layout, x, y);
    const ghost = hit && hit.type === 'staff' ? ghostAt(ref.layout, x, y) : null;
    if (!ghost) { g.innerHTML = ''; return; }
    const ledgers = ghost.ledgers.map((ly) => `<line x1="${ghost.x - 10}" x2="${ghost.x + 10}" y1="${ly}" y2="${ly}"/>`).join('');
    g.innerHTML = `${ledgers}<ellipse cx="${ghost.x}" cy="${ghost.y}" rx="6" ry="4.4" transform="rotate(-20 ${ghost.x} ${ghost.y})"/>`;
  });
  host.addEventListener('pointerleave', () => {
    const ref = cards.get(p.id);
    const g = ref && ref.layout && $('.ghost', ref.layout.svg);
    if (g) g.innerHTML = '';
  });

  // Touch on the selected note: stop the page from scrolling so the finger
  // can drag the note up and down. Anywhere else the page scrolls normally.
  host.addEventListener('touchstart', (e) => {
    const ref = cards.get(p.id);
    if (!ref || !ref.layout || e.touches.length !== 1 || state.mode === 'select') return;
    const hit = hitTest(ref.layout, ...Object.values(svgPoint(ref.layout, e.touches[0])));
    if (hit && hit.type === 'note' && isSelectedNote(hit.m, hit.i) && !p.measures[hit.m].notes[hit.i].rest) e.preventDefault();
  }, { passive: false });
  // Select mode: once a press-and-hold has started a selection, the finger
  // slides the selection instead of scrolling the page.
  host.addEventListener('touchmove', (e) => {
    if (gesture && gesture.select && gesture.area) e.preventDefault();
  }, { passive: false });
  host.addEventListener('contextmenu', (e) => {
    if (state.mode === 'select' && state.editingId === p.id) e.preventDefault();
  });

  host.addEventListener('pointerdown', (e) => {
    const ref = cards.get(p.id);
    if (!ref || !ref.layout || e.button > 0) return;
    const pt = svgPoint(ref.layout, e);
    const hit = hitTest(ref.layout, pt.x, pt.y);
    if (state.mode === 'select' && state.editingId === p.id) {
      if (ref.override) return toast('Showing another key while practising. Stop playback to edit.');
      const anchor = pointAt(ref.layout, pt.x, pt.y);
      if (!anchor) return;
      if (e.pointerType === 'mouse') e.preventDefault();
      const g = { id: e.pointerId, select: true, mouse: e.pointerType === 'mouse', shift: e.shiftKey, x0: e.clientX, y0: e.clientY, t0: Date.now(), hit, anchor, last: anchor, area: false };
      // Holding still for a moment starts a selection (needed on touch screens,
      // where a plain slide scrolls the page).
      g.timer = setTimeout(() => { if (gesture === g && !g.cancelled) startArea(p, g); }, 350);
      gesture = g;
      return;
    }
    if (!hit) return;
    if (e.pointerType === 'mouse') e.preventDefault();
    const note = hit.type === 'note' ? p.measures[hit.m].notes[hit.i] : null;
    const drag = note && !note.rest && isSelectedNote(hit.m, hit.i) && !e.shiftKey && !ref.override;
    gesture = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: Date.now(), hit, drag, dragged: false, snap: false, shift: e.shiftKey };
    if (drag) host.setPointerCapture(e.pointerId);
  });

  host.addEventListener('pointermove', (e) => {
    if (!gesture || gesture.id !== e.pointerId) return;
    const moved = Math.hypot(e.clientX - gesture.x0, e.clientY - gesture.y0);
    if (gesture.select) {
      if (!gesture.area) {
        if (gesture.mouse && moved > 5) startArea(p, gesture);
        else if (!gesture.mouse && moved > 10) { gesture.cancelled = true; clearTimeout(gesture.timer); }
        if (!gesture.area) return;
      }
      const ref = cards.get(p.id);
      if (!ref || !ref.layout) return;
      const pt = svgPoint(ref.layout, e);
      gesture.last = pointAt(ref.layout, pt.x, pt.y) || gesture.last;
      drawDragArea(ref.layout, gesture.anchor, gesture.last);
      return;
    }
    if (!gesture.drag) {
      if (moved > 10) gesture.cancelled = true; // it's a scroll, not a tap
      return;
    }
    // Dragging the selected note changes its pitch.
    const ref = cards.get(p.id);
    if (!ref || !ref.layout) return;
    const { y } = svgPoint(ref.layout, e);
    const d = diatonicUnder(ref.layout, gesture.hit.m, y);
    const note = selectedNote();
    if (d === null || !note || note.rest || d === diatonicIndex(note.step, note.oct)) return;
    if (!gesture.snap) { snapshot(p); gesture.snap = true; }
    gesture.dragged = true;
    const { step, oct } = fromDiatonic(d);
    Object.assign(note, { step, oct, alter: keyAlter(p.keySig, step) });
    audition(p, note);
    drawStave(p.id);
    refreshToolbar();
  });

  const finish = (e) => {
    if (!gesture || gesture.id !== e.pointerId) return;
    const g = gesture;
    gesture = null;
    if (g.select) return finishSelect(p, g, e);
    if (g.dragged) return changed(p);
    if (g.cancelled || e.type === 'pointercancel') return;
    if (Math.hypot(e.clientX - g.x0, e.clientY - g.y0) > 10 || Date.now() - g.t0 > 800) return;
    // Clicking the staff takes keyboard focus away from the title / notes fields.
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    tapStaff(p, g.hit, e, g.shift);
  };
  host.addEventListener('pointerup', finish);
  host.addEventListener('pointercancel', finish);
}

let gesture = null;

function startArea(p, g) {
  const ref = cards.get(p.id);
  if (!ref || !ref.layout) return;
  g.area = true;
  clearTimeout(g.timer);
  closeSelMenu();
  if (g.mouse) { try { ref.host.setPointerCapture(g.id); } catch (e) { /* ignore */ } }
  if (!g.mouse && navigator.vibrate) navigator.vibrate(10);
  drawDragArea(ref.layout, g.anchor, g.last);
}

function finishSelect(p, g, e) {
  clearTimeout(g.timer);
  const ref = cards.get(p.id);
  if (!ref || !ref.layout) return;
  if (g.cancelled || e.type === 'pointercancel') {
    if (g.area) drawStave(p.id);
    return;
  }
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  const dragged = g.area && (g.last.m !== g.anchor.m || Math.abs(g.last.x - g.anchor.x) > 8);
  if (dragged) selectBetween(p, ref.layout, g.anchor, g.last);
  else selectAt(p, g.hit, g.anchor, g.shift);
  changed(p, false);
  openSelMenuNear(p, e.clientX);
}

const isSelectedNote = (m, i) => !!state.sel && state.sel.m === m && state.sel.i === i && !state.selEnd;

// What a tap on the staff does.
function tapStaff(p, hit, e, shift) {
  const ref = cards.get(p.id);
  if (ref && ref.override) return toast('Showing another key while practising. Stop playback to edit.');
  if (hit.type === 'chord') return openChordPicker(p, hit.m, hit.slot, e.clientX, e.clientY);
  if (hit.type === 'note') {
    const note = p.measures[hit.m].notes[hit.i];
    // Shift+click extends a selection.
    if (shift && state.sel) {
      state.selEnd = { m: hit.m, i: hit.i };
      return changed(p, false);
    }
    const pitchDiffers = !note.rest && diatonicIndex(note.step, note.oct) !== hit.diatonic;
    if (state.replace && (note.rest || pitchDiffers) && !note.trip) {
      return overwriteAt(p, hit.m, hit.tick, newNoteAt(p, hit.diatonic));
    }
    if (isSelectedNote(hit.m, hit.i) && pitchDiffers) {
      snapshot(p);
      const { step, oct } = fromDiatonic(hit.diatonic);
      Object.assign(note, { step, oct, alter: keyAlter(p.keySig, step) });
      audition(p, note);
      return changed(p);
    }
    state.sel = { m: hit.m, i: hit.i };
    state.selEnd = null;
    if (!note.rest) audition(p, note);
    return changed(p, false);
  }
  if (hit.type === 'staff') {
    const note = newNoteAt(p, hit.diatonic);
    // Tapping the empty part of a bar puts the note on that beat.
    if (hit.padTick !== undefined && !note.trip) {
      // Snap to the grid of the chosen note length (at least an eighth note),
      // never before the music already in the bar.
      const grid = Math.max(12, DUR_TICKS[note.dur]);
      const used = measureTicks(p.measures[hit.m]);
      let tick = Math.floor(hit.padTick / grid) * grid;
      if (tick < used) tick = used;
      return placeAt(p, hit.m, tick, note);
    }
    insertNote(p, hit.m, hit.insertIndex, note);
  }
}

function newNoteAt(p, diatonic) {
  const { step, oct } = fromDiatonic(diatonic);
  return { rest: false, step, oct, alter: keyAlter(p.keySig, step), dur: state.tool.dur, dots: state.tool.dots, trip: state.tool.trip, tie: false };
}

function audition(p, note) {
  if (!note.rest) previewNote(midi(note), p.instrument);
}

// Re-draw after a change. `dirty` = the phrase data changed (needs saving).
function changed(p, dirty = true) {
  if (dirty) {
    if (p.category === 'study' && p.lesson && !(lessonRec(p.lesson).days || []).includes(today())) logPractice(p.lesson);
    save();
    if (player.currentId === p.id && player.state === 'paused') player.stop();
  }
  drawStave(p.id);
  refreshToolbar();
}

// ---------------------------------------------------------------- editing operations

function selectedNote() {
  const p = editing();
  if (!p || !state.sel) return null;
  const m = p.measures[state.sel.m];
  return (m && m.notes[state.sel.i]) || null;
}

function fits(measure, extraTicks, minusTicks = 0) {
  return measureTicks(measure) - minusTicks + extraTicks <= MEASURE_TICKS;
}

// A placeholder rest that keeps an unfinished triplet group complete.
const holdRest = (dur) => ({ rest: true, dur, dots: 0, trip: true, hold: true, tie: false });

function insertNote(p, m, index, note) {
  if (note.dur === '16') note.dots = 0;
  if (note.trip && !TRIPLET_DURATIONS.includes(note.dur)) note.trip = false;
  if (note.trip) note.dots = 0;
  const measure = p.measures[m];

  // Filling a triplet placeholder of the same length: just replace it.
  const at = measure.notes[index];
  if (note.trip && at && at.hold && at.dur === note.dur) {
    snapshot(p);
    measure.notes[index] = note;
    state.sel = { m, i: index };
    state.selEnd = null;
    audition(p, note);
    changed(p);
    return true;
  }
  // Never split a triplet group: move past its placeholders.
  while (measure.notes[index] && measure.notes[index].hold) index++;

  // A new triplet note starts a whole group of three (note + 2 placeholders).
  const group = note.trip ? [note, holdRest(note.dur), holdRest(note.dur)] : [note];
  if (!withOverflow(p, () => measure.notes.splice(index, 0, ...group))) return false;
  selectNote(p, note);
  audition(p, note);
  changed(p);
  return true;
}

// Make a change; if a bar overflows, push its last notes on to the next bar
// (adding bars up to the maximum). Restores everything if it can't fit.
function withOverflow(p, change) {
  const before = JSON.stringify(p.measures);
  change();
  for (let k = 0; k < p.measures.length; k++) {
    const ms = p.measures[k];
    const moved = [];
    while (measureTicks(ms) > MEASURE_TICKS && ms.notes.length) moved.unshift(ms.notes.pop());
    // Trailing rests that get pushed out are just space: drop them.
    while (moved.length && moved[moved.length - 1].rest && !moved[moved.length - 1].trip) moved.pop();
    if (!moved.length) continue;
    if (k + 1 >= p.measures.length) {
      if (p.measures.length >= MAX_MEASURES) {
        p.measures = JSON.parse(before);
        toast(`The phrase is full (${MAX_MEASURES} bars). Delete or shorten something first.`);
        return false;
      }
      p.measures.push(emptyMeasure());
    }
    p.measures[k + 1].notes.unshift(...moved);
  }
  state.undo.push({ id: p.id, json: JSON.stringify({ ...p, measures: JSON.parse(before) }) });
  return true;
}

function locate(p, note) {
  for (let m = 0; m < p.measures.length; m++) {
    const i = p.measures[m].notes.indexOf(note);
    if (i >= 0) return { m, i };
  }
  return null;
}

function selectNote(p, note, endNote = null) {
  state.sel = locate(p, note);
  state.selEnd = endNote && endNote !== note ? locate(p, endNote) : null;
}

// Rests filling `len` ticks starting at bar position `pos`.
function restsFor(pos, len) {
  const out = [];
  let t = pos;
  const end = pos + len;
  while (t < end) {
    const step = [[48, 'h'], [24, 'q'], [12, '8'], [6, '16']].find(([d]) => d <= end - t && t % d === 0);
    if (!step) break;
    out.push({ rest: true, dur: step[1], dots: 0, tie: false });
    t += step[0];
  }
  return out;
}

// Rests at the end of a bar are shown automatically; don't store them.
function trimTrailingRests(ms) {
  while (ms.notes.length) {
    const last = ms.notes[ms.notes.length - 1];
    if (last.rest && !last.trip) ms.notes.pop();
    else break;
  }
}

// Put a note on a given beat in the empty part of a bar (rests before it).
function placeAt(p, m, tick, note) {
  const ms = p.measures[m];
  const used = measureTicks(ms);
  if (tick < used) return overwriteAt(p, m, tick, note);
  const room = MEASURE_TICKS - tick;
  if (noteTicks(note) > room) {
    // Shorten to the longest value that fits on this beat.
    const fit = ['h', 'q', '8', '16'].find((d) => DUR_TICKS[d] <= room);
    if (!fit) return;
    Object.assign(note, { dur: fit, dots: 0 });
  }
  snapshot(p);
  ms.notes.push(...restsFor(used, tick - used), note);
  selectNote(p, note);
  audition(p, note);
  changed(p);
}

// Replace mode: the new note takes over the time from `tick`, overwriting
// whatever was there (the rhythm of everything after stays where it was).
function overwriteAt(p, m, tick, note) {
  const ms = p.measures[m];
  let t = 0;
  const items = ms.notes.map((n) => { const it = { n, start: t, end: t + noteTicks(n) }; t = it.end; return it; });
  if (tick >= t) return placeAt(p, m, tick, note);
  const len = noteTicks(note);
  if (tick + len > MEASURE_TICKS) return toast('That note is too long for the rest of this bar.');
  const hit = items.filter((it) => it.end > tick && it.start < tick + len);
  if (hit.some((it) => it.n.trip)) return toast('Can\'t overwrite part of a triplet. Tap the triplet note itself to change its pitch.');
  const crossing = items.find((it) => it.start < tick + len && it.end > tick + len);
  const before = items.filter((it) => it.end <= tick).map((it) => it.n);
  const after = items.filter((it) => it.start >= tick + len).map((it) => it.n);
  const tail = crossing ? restsFor(tick + len, crossing.end - (tick + len)) : [];
  const lead = items.length && before.length === 0 && tick > 0 ? restsFor(0, tick) : [];
  snapshot(p);
  ms.notes = [...lead, ...before, note, ...tail, ...after];
  trimTrailingRests(ms);
  selectNote(p, note);
  audition(p, note);
  changed(p);
}

function setDuration(dur) {
  state.tool.dur = dur;
  if (!TRIPLET_DURATIONS.includes(dur)) state.tool.trip = false;
  const p = editing();
  const note = selectedNote();
  if (p && note) {
    const measure = p.measures[state.sel.m];
    if (note.trip && dur !== note.dur) {
      toast('To change a triplet\'s length, delete it and enter it again.');
      return refreshToolbar();
    }
    const next = { ...note, dur, dots: dur === '16' ? 0 : note.dots };
    if (state.selEnd) return applyToRange((n) => { if (!n.trip) Object.assign(n, { dur, dots: dur === '16' ? 0 : n.dots }); }, true);
    if (!withOverflow(p, () => Object.assign(note, next))) return refreshToolbar();
    selectNote(p, note);
    return changed(p);
  }
  refreshToolbar();
}

function toggleDot() {
  const p = editing();
  const note = selectedNote();
  if (p && note) {
    if (note.dur === '16') return toast('Dotted sixteenths aren\'t supported.');
    if (note.trip) return toast('Triplet notes can\'t be dotted.');
    const dots = note.dots ? 0 : 1;
    if (!withOverflow(p, () => { note.dots = dots; })) return;
    selectNote(p, note);
    state.tool.dots = note.dots;
    return changed(p);
  }
  state.tool.dots = state.tool.dots ? 0 : 1;
  if (state.tool.dots) state.tool.trip = false;
  refreshToolbar();
}

// Triplet mode: new notes are entered as triplets.
function toggleTrip() {
  state.tool.trip = !state.tool.trip;
  if (state.tool.trip) {
    state.tool.dots = 0;
    if (!TRIPLET_DURATIONS.includes(state.tool.dur)) state.tool.dur = '8';
  }
  refreshToolbar();
}

function changeKey(p, toKey) {
  if (toKey === p.keySig) return;
  snapshot(p);
  p.measures = transposeMeasures(p.measures, p.keySig, toKey);
  p.keySig = toKey;
  save();
  drawStave(p.id);
  refreshToolbar();
  restartIfPlaying(p.id);
  const ks = KEY_SIGS.find((k) => k.key === toKey);
  toast(`Transposed to ${ks ? ks.label : toKey}`);
}

function toggleRest() {
  const p = editing();
  const note = selectedNote();
  if (!p) return;
  if (note) {
    snapshot(p);
    if (note.rest) {
      delete note.hold;
      const prev = previousPitched(p, state.sel.m, state.sel.i);
      Object.assign(note, { rest: false, step: prev ? prev.step : 'B', oct: prev ? prev.oct : 4, alter: prev ? prev.alter : keyAlter(p.keySig, 'B') });
    } else {
      note.rest = true;
      note.tie = false;
    }
    return changed(p);
  }
  // No selection: add a rest at the end of the first bar with room.
  const rest = { rest: true, dur: state.tool.dur, dots: state.tool.dots, trip: state.tool.trip, tie: false };
  const m = p.measures.findIndex((ms) => fits(ms, noteTicks(rest)));
  if (m < 0) return toast('All bars are full.');
  insertNote(p, m, p.measures[m].notes.length, rest);
}

function setAlter(alter) {
  const p = editing();
  const note = selectedNote();
  if (!p || !note || note.rest) return;
  snapshot(p);
  note.alter = alter;
  audition(p, note);
  changed(p);
}

function toggleTie() {
  const p = editing();
  const note = selectedNote();
  if (!p || !note || note.rest) return;
  snapshot(p);
  note.tie = !note.tie;
  changed(p);
}

function movePitch(dir, octave = false) {
  if (state.selEnd) return octave ? shiftOctave(dir) : shiftSemitone(dir);
  const p = editing();
  const note = selectedNote();
  if (!p || !note || note.rest) return;
  const d = diatonicIndex(note.step, note.oct) + dir * (octave ? 7 : 1);
  if (d < MIN_DIATONIC || d > MAX_DIATONIC) return;
  snapshot(p);
  const { step, oct } = fromDiatonic(d);
  Object.assign(note, { step, oct, alter: octave ? note.alter : keyAlter(p.keySig, step) });
  audition(p, note);
  changed(p);
}

function flatIndex(p) {
  const list = [];
  p.measures.forEach((ms, m) => ms.notes.forEach((_, i) => list.push({ m, i })));
  return list;
}

function moveSel(dir) {
  const p = editing();
  if (!p) return;
  const list = flatIndex(p);
  if (!list.length) return;
  let k = state.sel ? list.findIndex((s) => s.m === state.sel.m && s.i === state.sel.i) : -1;
  k = k < 0 ? (dir > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, k + dir));
  state.sel = list[k];
  state.selEnd = null;
  areaFromSel(p);
  const note = selectedNote();
  if (note) audition(p, note);
  changed(p, false);
}

function extendSel(dir) {
  const p = editing();
  if (!p || !state.sel) return moveSel(dir);
  const list = flatIndex(p);
  const end = state.selEnd || state.sel;
  let k = list.findIndex((s) => s.m === end.m && s.i === end.i) + dir;
  k = Math.max(0, Math.min(list.length - 1, k));
  state.selEnd = list[k].m === state.sel.m && list[k].i === state.sel.i ? null : list[k];
  areaFromSel(p);
  changed(p, false);
}

function deleteSelected() {
  const p = editing();
  if (!p || !state.sel) return;
  if (state.selEnd) {
    snapshot(p);
    const range = selectedRange();
    const firstM = range[0].m;
    const firstI = range[0].i;
    for (const s of [...range].reverse()) {
      const notes = p.measures[s.m].notes;
      if (notes[s.i].trip) notes[s.i] = holdRest(notes[s.i].dur);
      else notes.splice(s.i, 1);
    }
    p.measures.forEach((ms) => removeEmptyTriplets(ms.notes));
    state.selEnd = null;
    const list = flatIndex(p);
    const before = list.filter((x) => x.m < firstM || (x.m === firstM && x.i < firstI));
    state.sel = before.length ? before[before.length - 1] : null;
    if (state.mode === 'select') clearSelection();
    return changed(p);
  }
  snapshot(p);
  const { m, i } = state.sel;
  const notes = p.measures[m].notes;
  const note = notes[i];
  if (note.trip) {
    // Inside a triplet the note becomes a placeholder; a group that is all
    // placeholders disappears.
    notes[i] = holdRest(note.dur);
    removeEmptyTriplets(notes);
  } else {
    notes.splice(i, 1);
  }
  const list = flatIndex(p);
  // Select the note before the deleted one (or nothing).
  const before = list.filter((s) => s.m < m || (s.m === m && s.i < i));
  state.sel = before.length ? before[before.length - 1] : null;
  if (state.mode === 'select') clearSelection();
  changed(p);
}

function removeEmptyTriplets(notes) {
  let k = 0;
  while (k < notes.length) {
    if (!notes[k].trip) { k++; continue; }
    const target = 2 * DUR_TICKS[notes[k].dur];
    let j = k;
    let sum = 0;
    while (j < notes.length && notes[j].trip && sum < target) sum += noteTicks(notes[j++]);
    if (notes.slice(k, j).every((n) => n.hold)) notes.splice(k, j - k);
    else k = j;
  }
}

function previousPitched(p, m, i) {
  const list = flatIndex(p);
  let k = list.findIndex((s) => s.m === m && s.i === i);
  if (k < 0) k = list.length;
  for (let j = k - 1; j >= 0; j--) {
    const n = p.measures[list[j].m].notes[list[j].i];
    if (!n.rest) return n;
  }
  return null;
}

// Typing a letter: add that note after the selection, in the octave closest
// to the previous note.
function typeLetter(step) {
  const p = editing();
  if (!p) return;
  let m;
  let index;
  if (state.sel) {
    m = state.sel.m;
    index = state.sel.i + 1;
  } else {
    m = p.measures.findIndex((ms) => measureTicks(ms) < MEASURE_TICKS);
    if (m < 0) return toast('All bars are full.');
    index = p.measures[m].notes.length;
  }
  const prev = state.sel ? previousPitched(p, m, index) : previousPitched(p, m, index);
  const ref = prev ? diatonicIndex(prev.step, prev.oct) : diatonicIndex('B', 4);
  let best = null;
  for (let oct = 3; oct <= 7; oct++) {
    const d = diatonicIndex(step, oct);
    if (d < MIN_DIATONIC || d > MAX_DIATONIC) continue;
    if (best === null || Math.abs(d - ref) < Math.abs(best - ref)) best = d;
  }
  const { oct } = fromDiatonic(best);
  insertNote(p, m, index, { rest: false, step, oct, alter: keyAlter(p.keySig, step), dur: state.tool.dur, dots: state.tool.dots, trip: state.tool.trip, tie: false });
}

// ---------------------------------------------------------------- selection & clipboard

const CLIP_KEY = 'jazzlicks.clipboard';

function selectedRange() {
  const p = editing();
  if (!p || !state.sel) return [];
  const list = flatIndex(p);
  const a = list.findIndex((s) => s.m === state.sel.m && s.i === state.sel.i);
  if (a < 0) return [];
  if (!state.selEnd) return [list[a]];
  const b = list.findIndex((s) => s.m === state.selEnd.m && s.i === state.selEnd.i);
  if (b < 0) return [list[a]];
  return list.slice(Math.min(a, b), Math.max(a, b) + 1);
}

function selectedSet() {
  return new Set(selectedRange().map((s) => `${s.m}:${s.i}`));
}

const rangeNotes = (p) => selectedRange().map((s) => p.measures[s.m].notes[s.i]);

// The clipboard lives in this browser, so it can be pasted into any lick.
// { notes: [...], bars: [{ chords, notes }] | null, from: { keySig, tempo, ... } }
function clipboard() {
  try {
    const c = JSON.parse(localStorage.getItem(CLIP_KEY));
    if (Array.isArray(c)) return { notes: c, bars: null };
    return c && Array.isArray(c.notes) ? c : { notes: [], bars: null };
  } catch (e) {
    return { notes: [], bars: null };
  }
}

function setClipboard(clip) {
  try { localStorage.setItem(CLIP_KEY, JSON.stringify(clip)); } catch (e) { /* ignore */ }
}

const deep = (x) => JSON.parse(JSON.stringify(x));
const clipFrom = (p) => ({ keySig: p.keySig, tempo: p.tempo, style: p.style, instrument: p.instrument, title: p.title });

// Bars m0..m1 as standalone bars: a bar that starts without a chord gets the
// chord that was sounding there, so the harmony comes along.
function barsOf(p, m0, m1) {
  const bars = [];
  let current = null;
  for (let m = 0; m <= m1; m++) {
    const ms = p.measures[m];
    if (m >= m0) {
      const bar = deep(ms);
      bar.chords = bar.chords || [null, null];
      if (!bar.chords[0] && current) bar.chords[0] = { ...current };
      bars.push(bar);
    }
    for (const c of ms.chords || []) if (c) current = c;
  }
  return bars;
}

const plural = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
const barsLabel = (m0, m1) => (m0 === m1 ? `bar ${m0 + 1}` : `bars ${m0 + 1}–${m1 + 1}`);
const emptyBar = (ms) => !ms.notes.length && !(ms.chords || []).some(Boolean);

function copyNotes(p) {
  const notes = rangeNotes(p).map((n) => ({ ...n }));
  if (!notes.length) return toast('Select some notes first.');
  setClipboard({ notes, bars: null, from: clipFrom(p) });
  toast(`Copied ${plural(notes.length, 'note')}.`);
  refreshToolbar();
}

function copyBars(p, m0, m1) {
  const bars = barsOf(p, m0, m1);
  setClipboard({ notes: bars.flatMap((b) => deep(b.notes)), bars, from: clipFrom(p) });
  toast(`Copied ${plural(bars.length, 'bar')}${bars.some((b) => b.chords.some(Boolean)) ? ' (with chords)' : ''}.`);
  refreshToolbar();
}

// Ctrl+C.
function copySelection() {
  const p = editing();
  if (!p) return;
  const a = state.area;
  if (state.mode === 'select' && a) return a.whole ? copyBars(p, a.m0, a.m1) : copyNotes(p);
  if (!state.sel) return toast('Select some notes first.');
  // Whole bars selected (first to last note of bars): bring the chords too.
  const range = selectedRange();
  const first = range[0];
  const last = range[range.length - 1];
  const whole = first.i === 0 && last.i === p.measures[last.m].notes.length - 1;
  return whole ? copyBars(p, first.m, last.m) : copyNotes(p);
}

function copyAllBars(id) {
  const p = byId(id);
  if (!p) return;
  let last = p.measures.length - 1;
  while (last > 0 && emptyBar(p.measures[last])) last--;
  const bars = barsOf(p, 0, last);
  setClipboard({ notes: bars.flatMap((b) => deep(b.notes)), bars, from: clipFrom(p) });
  toast(`Copied ${plural(bars.length, 'bar')} of “${p.title}”. Paste them into any lick.`);
  if (state.editingId) refreshToolbar();
}

const isEmptyPhrase = (p) => p.measures.every(emptyBar);

// Put copied bars in at bar `start`: `over` writes over the bars there (adding
// bars at the end if needed), otherwise they are inserted.
function pasteBarsAt(p, bars, start, over, from) {
  const copies = deep(bars);
  const len = over ? Math.max(p.measures.length, start + copies.length) : p.measures.length + copies.length;
  if (len > MAX_MEASURES) {
    toast(`Not enough room: a lick can have at most ${MAX_MEASURES} bars.`);
    return null;
  }
  const wasEmpty = isEmptyPhrase(p);
  snapshot(p);
  if (over) copies.forEach((b, k) => { p.measures[start + k] = b; });
  else p.measures.splice(start, 0, ...copies);
  // An empty lick takes on the key of what's pasted into it.
  if (wasEmpty && from && from.keySig) p.keySig = from.keySig;
  return { start, count: copies.length };
}

// The first bar after the music (0 in an empty lick).
function afterMusic(p) {
  let m = p.measures.length;
  while (m > 0 && emptyBar(p.measures[m - 1])) m--;
  return m;
}

// Paste bars after bar `afterM`, using up empty bars there rather than
// pushing them along.
function pasteBarsAfter(p, clip, afterM) {
  const start = afterM + 1;
  const n = clip.bars.length;
  const over = p.measures.slice(start, start + n).every(emptyBar);
  return pasteBarsAt(p, clip.bars, start, over, clip.from);
}

// Select bars m0..m1 (and the notes in them).
function selectBars(p, m0, m1) {
  const list = [];
  for (let m = m0; m <= m1; m++) p.measures[m].notes.forEach((_, i) => list.push({ m, i }));
  setArea(p, m0, m1, list);
}

// Ctrl+V: paste after the selection (or after the music).
function pasteClipboard(clip = clipboard()) {
  const p = editing();
  if (!p) return;
  if (Array.isArray(clip)) clip = { notes: clip, bars: null };
  if (!clip.notes.length && !clip.bars) return toast('Nothing copied yet.');
  const range = selectedRange();
  if (clip.bars) {
    const afterM = state.mode === 'select' && state.area ? state.area.m1 : range.length ? range[range.length - 1].m : afterMusic(p) - 1;
    const put = pasteBarsAfter(p, clip, afterM);
    if (!put) return;
    // Select what was pasted, ready for octave / transpose.
    selectBars(p, put.start, put.start + put.count - 1);
    toast(`Pasted ${plural(put.count, 'bar')} into ${barsLabel(put.start, put.start + put.count - 1)}.`);
    return changed(p);
  }
  const copies = clip.notes.map((n) => ({ ...n }));
  let m;
  let index;
  if (range.length) {
    const last = range[range.length - 1];
    m = last.m;
    index = last.i + 1;
  } else {
    m = p.measures.length - 1;
    while (m > 0 && !p.measures[m].notes.length) m--;
    index = p.measures[m].notes.length;
  }
  if (!withOverflow(p, () => p.measures[m].notes.splice(index, 0, ...copies))) return;
  selectPasted(p, copies);
  changed(p);
}

function selectPasted(p, copies) {
  const locs = copies.map((n) => locate(p, n)).filter(Boolean);
  if (!locs.length) return clearSelection();
  setArea(p, locs[0].m, locs[locs.length - 1].m, locs);
}

// ---------------------------------------------------------------- select mode: choosing

function clearSelection() {
  state.sel = null;
  state.selEnd = null;
  state.area = null;
}

function setMode(mode) {
  state.mode = mode;
  clearSelection();
  closeSelMenu();
  const p = editing();
  if (p) changed(p, false);
}

// Select the notes `list` ({m, i} in order) within bars m0..m1. A bar at
// either end whose notes were all left out (the drag began after them) is
// dropped; an empty bar stays, so it can be pasted into.
function setArea(p, m0, m1, list) {
  if (list.length) {
    if (p.measures[m0].notes.length && list[0].m !== m0) m0 = list[0].m;
    if (p.measures[m1].notes.length && list[list.length - 1].m !== m1) m1 = list[list.length - 1].m;
  }
  state.sel = list.length ? { m: list[0].m, i: list[0].i } : null;
  state.selEnd = list.length > 1 ? { m: list[list.length - 1].m, i: list[list.length - 1].i } : null;
  let total = 0;
  for (let m = m0; m <= m1; m++) total += p.measures[m].notes.length;
  state.area = { m0, m1, whole: list.length === total };
}

// Everything between two dragged-to points.
function selectBetween(p, layout, a, b) {
  const [s, t] = isBefore(a, b) ? [a, b] : [b, a];
  const inside = layout.notes.filter((nt) => !nt.pad
    && (nt.m > s.m || (nt.m === s.m && nt.x >= s.x - 6))
    && (nt.m < t.m || (nt.m === t.m && nt.x <= t.x + 6)));
  setArea(p, s.m, t.m, inside.map((nt) => ({ m: nt.m, i: nt.i })));
}

// A tap: a note on its own, or else the whole bar. With one note already
// selected, tapping another note selects everything from the first to it
// (so: tap the first note, then the last). Shift+click extends any selection.
function selectAt(p, hit, at, shift = false) {
  if (hit && hit.type === 'note') {
    const one = state.area && state.sel && !state.selEnd;
    if ((one || (shift && state.sel)) && !(state.sel.m === hit.m && state.sel.i === hit.i)) {
      const list = flatIndex(p);
      const a = list.findIndex((x) => x.m === state.sel.m && x.i === state.sel.i);
      const b = list.findIndex((x) => x.m === hit.m && x.i === hit.i);
      if (a >= 0 && b >= 0) {
        const range = list.slice(Math.min(a, b), Math.max(a, b) + 1);
        return setArea(p, range[0].m, range[range.length - 1].m, range);
      }
    }
    return setArea(p, hit.m, hit.m, [{ m: hit.m, i: hit.i }]);
  }
  selectBars(p, hit ? hit.m : at.m, hit ? hit.m : at.m);
}

// Keep the highlight in step when the selection moves by keyboard.
function areaFromSel(p) {
  if (state.mode !== 'select') return;
  const range = selectedRange();
  if (!range.length) { state.area = null; return; }
  setArea(p, range[0].m, range[range.length - 1].m, range);
}

function selectAllBars() {
  const p = editing();
  if (!p) return;
  selectBars(p, 0, Math.max(0, afterMusic(p) - 1));
  changed(p, false);
  openSelMenuNear(p);
}

function removeBars(p, m0, m1) {
  if (m1 - m0 + 1 >= p.measures.length) return toast('A lick needs at least one bar.');
  snapshot(p);
  p.measures.splice(m0, m1 - m0 + 1);
  clearSelection();
  toast(`Removed ${barsLabel(m0, m1)}.`);
  changed(p);
}

function pasteNotesHow(p, how) {
  const clip = clipboard();
  const copies = clip.notes.map((n) => ({ ...n }));
  const range = selectedRange();
  const a = state.area;
  if (!copies.length) return;
  const ok = withOverflow(p, () => {
    if (how === 'into') {
      p.measures[a.m0].notes.push(...copies);
    } else if (how === 'before') {
      p.measures[range[0].m].notes.splice(range[0].i, 0, ...copies);
    } else if (how === 'after') {
      const last = range[range.length - 1];
      p.measures[last.m].notes.splice(last.i + 1, 0, ...copies);
    } else {
      const { m, i } = range[0];
      for (const sel of [...range].reverse()) p.measures[sel.m].notes.splice(sel.i, 1);
      p.measures[m].notes.splice(i, 0, ...copies);
    }
  });
  if (!ok) return;
  if (how === 'replace') p.measures.forEach((ms) => removeEmptyTriplets(ms.notes));
  selectPasted(p, copies);
  toast(`Pasted ${plural(copies.length, 'note')}.`);
  changed(p);
}

function pasteBarsHow(p, how) {
  const clip = clipboard();
  const a = state.area;
  const start = how === 'after' ? a.m1 + 1 : a.m0;
  const put = pasteBarsAt(p, clip.bars, start, how === 'over', clip.from);
  if (!put) return;
  selectBars(p, put.start, put.start + put.count - 1);
  toast(`Pasted ${plural(put.count, 'bar')} into ${barsLabel(put.start, put.start + put.count - 1)}.`);
  changed(p);
}

// ---------------------------------------------------------------- select mode: the menu

let selMenu = null;

function closeSelMenu() {
  if (selMenu) {
    selMenu.el.remove();
    selMenu = null;
    document.body.style.paddingBottom = '';
  }
}

// Open the menu just below (or above) the highlighted area, so it doesn't
// cover the selected notes.
function openSelMenuNear(p, cx) {
  const ref = cards.get(p.id);
  if (!ref) return;
  const rects = ref.layout ? [...ref.layout.svg.querySelectorAll('.sel-area rect')].map((r) => r.getBoundingClientRect()) : [];
  if (!rects.length) rects.push(ref.host.getBoundingClientRect());
  const box = {
    left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)),
    top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)),
  };
  openSelMenu(p, cx === undefined ? (box.left + box.right) / 2 : cx, box);
}

function openSelMenu(p, cx, box) {
  closeSelMenu();
  const a = state.area;
  if (!a) return;
  const n = selectedRange().length;
  const clip = clipboard();
  const where = barsLabel(a.m0, a.m1);
  const reopen = () => { if (state.area) openSelMenuNear(p, cx); };
  const btn = (label, fn, { keep = false, cls = '', title = '' } = {}) => h('button', {
    class: `sm-btn ${cls}`.trim(), title,
    onclick: () => { closeSelMenu(); fn(); if (keep) reopen(); },
  }, label);
  const section = (label, ...buttons) => h('div', { class: 'sm-section' },
    h('div', { class: 'sm-label' }, label), h('div', { class: 'sm-buttons' }, ...buttons.filter(Boolean)));

  const hasChords = p.measures.slice(a.m0, a.m1 + 1).some((ms) => (ms.chords || []).some(Boolean));
  const title = n ? `${plural(n, 'note')} · ${where}` : `${where[0].toUpperCase()}${where.slice(1)} (no notes)`;
  const tip = n === 1 ? h('p', { class: 'sm-tip' }, 'Tip: tap another note to select everything from here to there.') : null;

  // Copy: when only part of a bar is chosen, offer the whole bar too.
  const withChords = hasChords ? ' with chords' : '';
  let copy = null;
  if (n && a.whole) {
    copy = section('Copy',
      btn(`Copy ${where}${withChords}`, () => copyBars(p, a.m0, a.m1), { cls: 'primary' }),
      hasChords ? btn('Copy the notes only', () => copyNotes(p)) : null);
  } else if (n) {
    copy = section('Copy',
      btn(n === 1 ? 'Copy this note' : `Copy these ${n} notes`, () => copyNotes(p), { cls: 'primary' }),
      btn(`Copy the whole ${where}${withChords}`, () => copyBars(p, a.m0, a.m1)));
  } else if (hasChords) {
    copy = section('Copy', btn(`Copy ${where} (chords)`, () => copyBars(p, a.m0, a.m1)));
  }

  let paste = null;
  if (clip.bars) {
    const len = clip.bars.length;
    const targetEmpty = p.measures.slice(a.m0, a.m0 + len).every(emptyBar);
    paste = section(`Paste the ${plural(len, 'copied bar')}`,
      btn(`${targetEmpty ? 'Paste into' : 'Paste over'} ${barsLabel(a.m0, a.m0 + len - 1)}`, () => pasteBarsHow(p, 'over'), { cls: targetEmpty ? 'primary' : '' }),
      btn(`Insert before ${barsLabel(a.m0, a.m0)}`, () => pasteBarsHow(p, 'before')),
      btn(`Insert after ${barsLabel(a.m1, a.m1)}`, () => pasteBarsHow(p, 'after')));
  } else if (clip.notes.length) {
    const label = `Paste the ${plural(clip.notes.length, 'copied note')}`;
    paste = n
      ? section(label,
        btn('Replace the selection', () => pasteNotesHow(p, 'replace')),
        btn('Insert before', () => pasteNotesHow(p, 'before')),
        btn('Insert after', () => pasteNotesHow(p, 'after')))
      : section(label, btn(`Paste into ${barsLabel(a.m0, a.m0)}`, () => pasteNotesHow(p, 'into'), { cls: 'primary' }));
  }

  const change = n ? section('Change',
    btn('8va ▲', () => shiftOctave(1), { keep: true, title: 'Octave up' }),
    btn('8va ▼', () => shiftOctave(-1), { keep: true, title: 'Octave down' }),
    btn('½ ▲', () => shiftSemitone(1), { keep: true, title: 'Up a semitone' }),
    btn('½ ▼', () => shiftSemitone(-1), { keep: true, title: 'Down a semitone' })) : null;

  const more = section('More',
    n ? btn('→ New lick', newLickFromSelection, { title: 'Make a new lick from the selection' }) : null,
    n ? btn('Delete notes', deleteSelected, { cls: 'danger' }) : null,
    a.whole && p.measures.length > a.m1 - a.m0 + 1 ? btn(`Remove ${where}`, () => removeBars(p, a.m0, a.m1), { cls: 'danger' }) : null);

  const el = h('div', { class: 'sel-menu', role: 'dialog', 'aria-label': 'Selection' },
    h('div', { class: 'sm-head' },
      h('span', {}, title),
      h('button', { class: 'sm-close', 'aria-label': 'Close', onclick: closeSelMenu }, '✕')),
    tip, copy, paste, change,
    more.querySelector('button') ? more : null);
  document.body.appendChild(el);
  // Next to the pointer, kept on screen (and above the phone toolbar).
  const r = el.getBoundingClientRect();
  const bar = document.body.classList.contains('is-editing') && $('.toolbar') ? $('.toolbar').getBoundingClientRect() : null;
  const bottomLimit = bar && bar.top > window.innerHeight / 2 ? bar.top - 8 : window.innerHeight - 8;
  // Phones: a panel docked just above the toolbar, with the music scrolled up
  // so the selected notes (and the notes around them) stay visible and tappable.
  if (window.innerWidth <= 600) {
    el.classList.add('sheet');
    el.style.bottom = `${window.innerHeight - bottomLimit}px`;
    const sheetTop = el.getBoundingClientRect().top;
    const ref = cards.get(p.id);
    const staff = ref ? ref.host.getBoundingClientRect() : box;
    const below = Math.max(box.bottom, Math.min(staff.bottom, box.bottom + 40)) + 8 - sheetTop;
    if (below > 0) {
      document.body.style.paddingBottom = `${Math.ceil(window.innerHeight)}px`; // room to scroll
      window.scrollBy({ top: Math.min(below, Math.max(0, box.top - 70)) });
    }
    selMenu = { el, id: p.id };
    return;
  }
  const left = Math.min(Math.max(8, cx - r.width / 2), window.innerWidth - r.width - 8);
  let top = box.bottom + 6;
  if (top + r.height > bottomLimit) {
    top = box.top - r.height - 6; // above the selection
    if (top < 8) top = Math.max(8, bottomLimit - r.height); // no room either way: as low as possible
  }
  el.style.left = `${Math.max(8, left)}px`;
  el.style.top = `${top}px`;
  selMenu = { el, id: p.id };
}

document.addEventListener('pointerdown', (e) => {
  if (selMenu && !selMenu.el.contains(e.target)) closeSelMenu();
}, true);

// Card menu: append the copied bars (or notes) to the end of a lick.
function pasteIntoLick(id) {
  const p = byId(id);
  const clip = clipboard();
  if (!p) return;
  if (!clip.notes.length && !clip.bars) return toast('Nothing copied yet.');
  if (clip.bars) {
    // Straight after the music, using up any empty bars there.
    if (!pasteBarsAt(p, clip.bars, afterMusic(p), true, clip.from)) return;
  } else {
    const copies = clip.notes.map((n) => ({ ...n }));
    let m = p.measures.length - 1;
    while (m > 0 && !p.measures[m].notes.length) m--;
    if (!withOverflow(p, () => p.measures[m].notes.splice(p.measures[m].notes.length, 0, ...copies))) return;
  }
  save();
  rebuildCard(id);
  toast(`Pasted into “${p.title}”.`);
}

// A new lick made from the clipboard (or the current selection).
function newLickFrom(clip, title) {
  if (!clip.notes.length && !clip.bars) return toast('Nothing copied yet.');
  const p = newPhrase(activeTab);
  const from = clip.from || {};
  Object.assign(p, {
    keySig: from.keySig || p.keySig,
    tempo: from.tempo || p.tempo,
    style: from.style || p.style,
    instrument: from.instrument || p.instrument,
    title: title || (from.title ? `${from.title} (part)` : p.title),
  });
  if (clip.bars) {
    p.measures = deep(clip.bars).slice(0, MAX_MEASURES);
  } else {
    p.measures = [emptyMeasure()];
    p.measures[0].notes = clip.notes.map((n) => ({ ...n }));
    if (!withOverflow(p, () => {})) return;
  }
  state.undo = state.undo.filter((u) => u.id !== p.id);
  state.phrases.unshift(p);
  save();
  state.editingId = p.id;
  clearSelection();
  closeSelMenu();
  renderAll();
  const ref = cards.get(p.id);
  if (ref) ref.el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  toast('New lick created. Rename it at the top.');
}

function newLickFromSelection() {
  const p = editing();
  if (!p || !state.sel) return toast('Select some notes first.');
  copySelection();
  newLickFrom(clipboard());
}

function duplicateSelection() {
  const p = editing();
  if (!p || !state.sel) return toast('Select some notes first.');
  pasteClipboard(rangeNotes(p));
}

// Change every selected note; `reflow` re-checks bar lengths afterwards.
function applyToRange(fn, reflow = false) {
  const p = editing();
  if (!p || !state.sel) return;
  const notes = rangeNotes(p);
  const first = notes[0];
  const last = notes[notes.length - 1];
  if (reflow) {
    if (!withOverflow(p, () => notes.forEach(fn))) return;
  } else {
    snapshot(p);
    notes.forEach(fn);
  }
  selectNote(p, first, last);
  if (notes.length === 1 && !first.rest) audition(p, first);
  changed(p);
}

function shiftOctave(dir) {
  const p = editing();
  if (!p || !state.sel) return toast('Select some notes first.');
  const notes = rangeNotes(p).filter((n) => !n.rest);
  const ok = notes.every((n) => {
    const d = diatonicIndex(n.step, n.oct) + 7 * dir;
    return d >= MIN_DIATONIC && d <= MAX_DIATONIC;
  });
  if (!ok) return toast(`Can't go an octave ${dir > 0 ? 'higher' : 'lower'}: some notes would be out of range.`);
  applyToRange((n) => { if (!n.rest) n.oct += dir; });
}

function shiftSemitone(dir) {
  const p = editing();
  if (!p || !state.sel) return toast('Select some notes first.');
  const flats = dir < 0 || isFlatKey(p.keySig);
  applyToRange((n) => {
    if (n.rest) return;
    const sp = spellMidi(midi(n) + dir, flats);
    const d = diatonicIndex(sp.step, sp.oct);
    if (d >= MIN_DIATONIC && d <= MAX_DIATONIC) Object.assign(n, sp);
  });
}

function changeMeasures(delta) {
  const p = editing();
  if (!p) return;
  const n = p.measures.length + delta;
  if (n < 1 || n > MAX_MEASURES) return;
  snapshot(p);
  if (delta > 0) p.measures.push(emptyMeasure());
  else {
    p.measures.pop();
    if (state.sel && state.sel.m >= n) state.sel = null;
    if (state.area && state.area.m1 >= n) { clearSelection(); closeSelMenu(); }
  }
  changed(p);
}

// ---------------------------------------------------------------- chord picker

let picker = null;

function closeChordPicker() {
  if (picker) {
    picker.el.remove();
    picker = null;
  }
}

function openChordPicker(p, m, slot, cx, cy) {
  closeChordPicker();
  const current = p.measures[m].chords[slot];
  const st = { root: current ? current.root : null, quality: current ? current.quality : null };
  const flats = isFlatKey(p.keySig);
  const el = h('div', { class: 'picker', role: 'dialog', 'aria-label': 'Chord' });
  picker = { el, p, m, slot };
  let snapshotted = false;

  const commit = () => {
    if (!st.root || !st.quality) return;
    if (!snapshotted) { snapshot(p); snapshotted = true; }
    p.measures[m].chords[slot] = { root: st.root, quality: st.quality };
    save();
    drawStave(p.id);
  };

  const draw = () => {
    el.innerHTML = '';
    const roots = h('div', { class: 'roots' }, CHORD_ROOTS.map((names) => {
      if (names.length === 1) {
        return h('button', { class: 'root' + (st.root === names[0] ? ' on' : ''), onclick: () => { st.root = names[0]; commit(); draw(); } }, prettyRoot(names[0]));
      }
      const ordered = flats ? [names[1], names[0]] : names;
      return h('div', { class: 'root pair' }, ordered.map((nm) => h('button', {
        class: st.root === nm ? 'on' : '', onclick: () => { st.root = nm; commit(); draw(); },
      }, prettyRoot(nm))));
    }));
    const quals = h('div', { class: 'quals' }, CHORD_QUALITIES.map((q) => h('button', {
      class: 'qual' + (st.quality === q.id ? ' on' : ''), onclick: () => { st.quality = q.id; commit(); draw(); },
    }, q.label)));
    el.append(
      h('div', { class: 'picker-title' }, `Bar ${m + 1}, beat ${slot === 0 ? 1 : 3}`),
      roots, quals,
      h('div', { class: 'picker-actions' },
        h('button', {
          class: 'btn', disabled: !current && !(st.root && st.quality),
          onclick: () => { snapshot(p); p.measures[m].chords[slot] = null; save(); drawStave(p.id); closeChordPicker(); },
        }, 'Remove'),
        h('button', { class: 'btn primary', onclick: closeChordPicker }, 'Done')));
  };
  draw();
  document.body.append(el);
  const r = el.getBoundingClientRect();
  const left = Math.max(8, Math.min(cx - r.width / 2, window.innerWidth - r.width - 8));
  let top = cy + 14;
  if (top + r.height > window.innerHeight - 8) top = Math.max(8, cy - r.height - 14);
  el.style.left = `${left + window.scrollX}px`;
  el.style.top = `${top + window.scrollY}px`;
}

document.addEventListener('pointerdown', (e) => {
  if (picker && !picker.el.contains(e.target) && !e.target.closest('.stave-host')) closeChordPicker();
}, true);

// ---------------------------------------------------------------- phrase-level actions

function setEditing(id) {
  closeChordPicker();
  const prev = state.editingId;
  state.editingId = id;
  state.sel = null;
  state.selEnd = null;
  state.area = null;
  closeSelMenu();
  document.body.classList.toggle('is-editing', !!id);
  if (prev && prev !== id) rebuildCard(prev);
  if (id) rebuildCard(id);
  else if (prev) rebuildCard(prev);
  if (id) {
    const ref = cards.get(id);
    ref && ref.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function addPhrase(group) {
  if (CATEGORIES.find((c) => c.id === activeTab)?.pages) { setTab('licks'); group = undefined; } // Theory and Ear hold no items
  const p = newPhrase(activeTab);
  if (typeof group === 'string') p.group = group;
  else if (groupView() && groupView() !== NO_GROUP) p.group = groupView(); // + New while viewing a group
  if (searchQuery) { searchQuery = ''; $('#search').value = ''; }
  state.phrases.unshift(p);
  save();
  state.editingId = p.id;
  state.sel = null;
  renderAll();
  const ref = cards.get(p.id);
  if (ref) {
    ref.el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    $('.title', ref.el).select();
  }
}

function duplicatePhrase(id) {
  const p = byId(id);
  if (!p) return;
  const copy = { ...JSON.parse(JSON.stringify(p)), id: uid(), title: `${p.title} (copy)` };
  state.phrases.splice(state.phrases.indexOf(p) + 1, 0, copy);
  save();
  renderAll();
}

function movePhrase(id, dir) {
  const i = state.phrases.findIndex((p) => p.id === id);
  if (i < 0) return;
  const cat = categoryOf(state.phrases[i]);
  let j = i + dir;
  while (j >= 0 && j < state.phrases.length && categoryOf(state.phrases[j]) !== cat) j += dir;
  if (j < 0 || j >= state.phrases.length) return;
  [state.phrases[i], state.phrases[j]] = [state.phrases[j], state.phrases[i]];
  save();
  renderAll();
}

function deletePhrase(id) {
  const p = byId(id);
  if (!p) return;
  if (!confirm(`Delete “${p.title}”?`)) return;
  if (player.currentId === id) player.stop();
  state.phrases = state.phrases.filter((x) => x.id !== id);
  state.deleted[id] = Date.now();
  if (state.editingId === id) state.editingId = null;
  save();
  renderAll();
}

// ---------------------------------------------------------------- playback

function setPlayIcon(btn, st) {
  btn.innerHTML = st === 'playing' ? ICONS.pause : st === 'loading' ? ICONS.loading : ICONS.play;
  btn.classList.toggle('active', st === 'playing' || st === 'loading');
  btn.setAttribute('aria-label', st === 'playing' ? 'Pause' : 'Play');
}

let lastPlayingEl = null;
function hooksFor(id) {
  const lessonOf = () => { const p = byId(id); return p && p.category === 'study' && p.lesson ? p : null; };
  return {
    onState: (st) => {
      const sp = st === 'playing' ? lessonOf() : null;
      if (sp && (sp.practice || 'off') === 'off') logPractice(sp.lesson, { tempo: sp.tempo, key: sp.keySig });
      const ref = cards.get(id);
      if (!ref) return;
      setPlayIcon(ref.playBtn, st);
      if (st === 'stopped' && (ref.override || !ref.passBadge.hidden)) {
        ref.passBadge.hidden = true;
        if (ref.override) { ref.override = null; drawStave(id); }
      }
    },
    onPass: (ps) => {
      const sp = lessonOf();
      if (sp && ps.phrase) logPractice(sp.lesson, { tempo: ps.phrase.tempo, key: ps.phrase.keySig });
      const ref = cards.get(id);
      if (!ref) return;
      ref.passBadge.hidden = false;
      ref.passBadge.textContent = ps.label;
      // In "12 keys", show the notation in the key being played.
      const p = byId(id);
      if (p && p.practice === 'keys') {
        ref.override = ps.k === 0 ? null : ps.phrase;
        drawStave(id);
      }
    },
    onNote: (m, i) => {
      if (lastPlayingEl) lastPlayingEl.classList.remove('playing');
      lastPlayingEl = null;
      if (m === null || m === undefined) return;
      const ref = cards.get(id);
      const el = ref && ref.layout && noteElement(ref.layout, m, i);
      if (el) {
        el.classList.add('playing');
        lastPlayingEl = el;
      }
    },
    onError: toast,
  };
}

function togglePlay(id) {
  const p = byId(id);
  if (!p) return;
  if (!p.measures.some((m) => m.notes.length || m.chords.some(Boolean))) return toast('Add some notes or chords first.');
  player.toggle(p, hooksFor(id));
}

function restartIfPlaying(id) {
  const p = byId(id);
  if (!p || player.currentId !== id) return;
  if (player.state === 'playing') player.play(p, hooksFor(id));
  else player.stop(); // paused: the next play starts fresh with the new settings
}

// ---------------------------------------------------------------- recording (Minus 1)

let rec = null; // { id, capture, started, t0, timer }
const takes = new Map(); // id -> { take, n, trackGain, micGain, offsetMs, url }

async function toggleRecord(id) {
  if (rec) return stopRecording();
  const p = byId(id);
  if (!p) return;
  if (!p.measures.some((m) => m.chords.some(Boolean))) return toast('Add some chords first.');
  unlockAudio(); // inside the tap, before waiting for the microphone
  setAudioSessionType('play-and-record');
  const ref = cards.get(id);
  if (ref && ref.recBtn) ref.recBtn.textContent = 'Mic…';
  let capture;
  try {
    capture = await startCapture(await openMic());
  } catch (e) {
    setAudioSessionType('playback');
    updateRecUI(id);
    return toast(e.message || 'Could not start recording.');
  }
  rec = { id, capture, started: false, t0: 0, timer: null };
  const hooks = hooksFor(id);
  const recHooks = {
    ...hooks,
    onState: (st) => {
      hooks.onState(st);
      if (!rec || rec.id !== id) return;
      if (st === 'playing' && !rec.started) {
        rec.started = true;
        rec.t0 = Date.now();
        capture.start();
      } else if (st === 'paused') {
        player.stop(); // pausing ends the take
      } else if (st === 'stopped') {
        finishRecording();
      }
    },
  };
  // The track loops (with a bar of count-in) until you press Stop. Notes are
  // planned further ahead while recording so a busy moment on the page
  // can't make the track stumble (it still plays exactly on time).
  Tone.getContext().lookAhead = 0.35;
  player.play({ ...p, loop: true, countIn: true }, recHooks);
  rec.timer = setInterval(() => updateRecUI(id), 200);
  updateRecUI(id);
  toast(storedLatencyMs() === null
    ? 'Recording… Tip: press ⏱ once to measure your device\'s delay so takes line up exactly.'
    : 'Recording… press ■ Stop when you\'re done. Headphones keep the track out of the mic.');
}

let calibrating = false;

async function runCalibration(id) {
  if (rec || calibrating) return;
  if (!confirm('Calibrate the recording timing\n\nYou\'ll hear 10 clicks. Clap, or play a short note on your instrument, exactly on each click (from the 3rd one on).\n\nWith no headphones you can also just stay quiet: the mic will hear the clicks from the speakers.')) return;
  if (player.state !== 'stopped') player.stop();
  unlockAudio();
  setAudioSessionType('play-and-record');
  calibrating = true;
  try {
    const ms = await calibrate((k, n) => toast(`Click ${k} of ${n}${k < 3 ? ' – get ready' : ' – clap on the click'}`));
    if (ms === null) {
      toast('Couldn\'t hear clear claps on the clicks. Try again a little louder, closer to the mic.');
    } else {
      toast(`Measured delay: ${ms} ms. Your takes on this device are now lined up by that much.`);
      // Apply to the take on screen too.
      const t = takes.get(id);
      if (t) { t.take.latency = ms / 1000; t.take.calibrated = true; t.offsetMs = 0; renderTake(id); }
    }
  } catch (e) {
    toast(e.message || 'Calibration failed.');
  }
  calibrating = false;
  setAudioSessionType('playback');
}

function stopRecording() {
  if (!rec) return;
  if (player.currentId === rec.id) player.stop(); // → finishRecording via the 'stopped' state
  else finishRecording();
}

async function finishRecording() {
  const r = rec;
  rec = null;
  if (!r) return;
  clearInterval(r.timer);
  Tone.getContext().lookAhead = 0.1;
  const take = await r.capture.stop();
  setAudioSessionType('playback');
  if (player.currentId === r.id) player.stop();
  updateRecUI(r.id);
  if (!r.started || take.mic.length < take.sampleRate) return toast('That take was too short to keep.');
  const prev = takes.get(r.id);
  if (prev && prev.url) URL.revokeObjectURL(prev.url);
  takes.set(r.id, {
    take, n: prev ? prev.n + 1 : 1,
    trackGain: prev ? prev.trackGain : mixPref('trackGain', 1), micGain: prev ? prev.micGain : mixPref('micGain', 3.8), offsetMs: prev ? prev.offsetMs : 0,
  });
  renderTake(r.id);
}

// Track / You levels: the last ones you set are remembered on this device
// (your playing starts at 380%: a raw microphone is much quieter than the track).
const MIX_KEY = 'jazzlicks.takeMix';
function mixPref(key, fallback) {
  try {
    const v = (JSON.parse(localStorage.getItem(MIX_KEY)) || {})[key];
    return typeof v === 'number' ? v : fallback;
  } catch (e) {
    return fallback;
  }
}
function saveMixPref(key, value) {
  try {
    const all = JSON.parse(localStorage.getItem(MIX_KEY)) || {};
    all[key] = value;
    localStorage.setItem(MIX_KEY, JSON.stringify(all));
  } catch (e) { /* ignore */ }
}

const clock = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

function updateRecUI(id) {
  const ref = cards.get(id);
  if (!ref || !ref.recBtn) return;
  const on = rec && rec.id === id;
  ref.recBtn.classList.toggle('on', !!on);
  if (!on) {
    ref.recBtn.textContent = '● Rec';
    ref.recBtn.style.removeProperty('--lvl');
    return;
  }
  ref.recBtn.textContent = rec.started ? `■ Stop ${clock((Date.now() - rec.t0) / 1000)}` : '■ Stop';
  // The button's glow follows the microphone level.
  ref.recBtn.style.setProperty('--lvl', Math.min(1, rec.capture.level() * 3).toFixed(2));
}

function takeName(id, ext) {
  const p = byId(id);
  const t = takes.get(id);
  const base = ((p && p.title) || 'Take').replace(/[\\/:*?"<>|]+/g, '-').trim();
  return `${base} - take ${t ? t.n : 1}.${ext}`;
}

function download(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}

function renderTake(id) {
  const t = takes.get(id);
  const ref = cards.get(id);
  if (!ref || !ref.takeHost) return;
  if (!t) return ref.takeHost.replaceChildren();
  if (t.url) URL.revokeObjectURL(t.url);
  t.url = URL.createObjectURL(encodeWav(mixTake(t.take, t)));
  const seconds = t.take.mic.length / t.take.sampleRate;
  const slider = (label, key, min, max, step, fmt, title) => {
    const out = h('span', { class: 'take-val' }, fmt(t[key]));
    const input = h('input', { type: 'range', min, max, step, value: t[key], 'aria-label': label });
    input.addEventListener('input', () => { t[key] = Number(input.value); out.textContent = fmt(t[key]); });
    input.addEventListener('change', () => { // re-mix when let go
      if (key === 'trackGain' || key === 'micGain') saveMixPref(key, t[key]);
      renderTake(id);
    });
    return h('label', { class: 'take-ctl', title }, h('span', { class: 'take-lbl' }, label), input, out);
  };
  const pct = (v) => `${Math.round(v * 100)}%`;
  const mp3Btn = h('button', { class: 'btn primary' }, '⬇ Download MP3');
  mp3Btn.addEventListener('click', async () => {
    mp3Btn.disabled = true;
    try {
      const blob = await encodeMp3(mixTake(t.take, t), (f) => { mp3Btn.textContent = `Making MP3… ${Math.round(f * 100)}%`; });
      download(blob, takeName(id, 'mp3'));
    } catch (e) {
      toast(e.message || 'Could not make the MP3.');
    }
    mp3Btn.disabled = false;
    mp3Btn.textContent = '⬇ Download MP3';
  });
  ref.takeHost.replaceChildren(h('div', { class: 'take' },
    h('div', { class: 'take-head' },
      h('strong', {}, `Your take ${t.n}`), h('span', { class: 'muted' }, clock(seconds)),
      h('button', { class: 'take-x', title: 'Discard this take', 'aria-label': 'Discard this take', onclick: () => {
        if (!confirm('Discard this take?')) return;
        URL.revokeObjectURL(t.url);
        takes.delete(id);
        renderTake(id);
      } }, '✕')),
    h('audio', { controls: true, src: t.url, preload: 'auto' }),
    h('div', { class: 'take-ctls' },
      slider('Track', 'trackGain', 0, 2, 0.05, pct, 'Volume of the Minus 1 track'),
      slider('You', 'micGain', 0, 6, 0.05, pct, 'Volume of your playing'),
      slider('Timing', 'offsetMs', -300, 300, 5, (v) => `${v > 0 ? '+' : ''}${v} ms`, 'Fine-tune: if you sound late against the track, move this right; early, move it left')),
    h('div', { class: 'take-sync' },
      h('span', { class: 'muted' }, `Delay correction: ${Math.round(t.take.latency * 1000)} ms (${t.take.calibrated ? 'measured on this device' : 'estimated – calibrate for accuracy'})`),
      h('button', { class: 'btn', onclick: () => runCalibration(id) }, '⏱ Calibrate')),
    h('div', { class: 'take-actions' },
      mp3Btn,
      h('button', { class: 'btn', onclick: () => download(encodeWav(mixTake(t.take, t)), takeName(id, 'wav')) }, 'WAV')),
    h('p', { class: 'muted take-note' }, 'Takes aren\'t saved in the app: download the MP3 to keep it. Recording again replaces this take.')));
}

// ---------------------------------------------------------------- study course

const STUDY_KEY = 'jazzlicks.study';
function studyState() {
  let local;
  try { local = { done: {}, open: '1.1', key: 'own', ...(JSON.parse(localStorage.getItem(STUDY_KEY)) || {}) }; } catch (e) { local = { done: {}, open: '1.1', key: 'own' }; }
  // The study key is synced with the learner, so all your devices use the same one.
  const rec = state.study[learnerKey()];
  if (rec && rec.prefs && rec.prefs.key) local.key = rec.prefs.key;
  return local;
}
function setStudy(patch) {
  const next = { ...studyState(), ...patch };
  try { localStorage.setItem(STUDY_KEY, JSON.stringify(next)); } catch (e) { /* ignore */ }
  if (patch.key) {
    learner().prefs = { key: patch.key, at: Date.now() };
    save();
  }
  return next;
}
const checkResults = new Map(); // lesson id -> last results

// Who is studying: progress is kept per learner name, so people who share a
// collection keep separate progress, and the same name on your phone and
// laptop shares it.
const LEARNER_KEY = 'jazzlicks.learner';
function learnerName() {
  try { return localStorage.getItem(LEARNER_KEY) || 'Me'; } catch (e) { return 'Me'; }
}
const learnerKey = () => learnerName().trim().toLowerCase() || 'me';
function learner() {
  const k = learnerKey();
  if (!state.study[k]) state.study[k] = { name: learnerName(), lessons: {} };
  return state.study[k];
}
const lessonRec = (id) => (state.study[learnerKey()] && state.study[learnerKey()].lessons[id]) || {};
const isDone = (id) => !!lessonRec(id).done;
function updateLesson(id, fn) {
  const L = learner();
  const rec = { keys: [], days: [], ...(L.lessons[id] || {}) };
  fn(rec);
  L.lessons[id] = rec;
  save();
}
function setDone(id, done) {
  updateLesson(id, (r) => { r.done = done; r.doneAt = Date.now(); });
}
const today = () => new Date().toISOString().slice(0, 10);
// Log practice on a lesson: today's date, and the tempo / key played.
function logPractice(id, { tempo, key } = {}) {
  updateLesson(id, (r) => {
    r.last = Date.now();
    if (!r.days.includes(today())) r.days = [...r.days, today()];
    if (tempo) r.maxTempo = Math.max(r.maxTempo || 0, tempo);
    if (key && !r.keys.includes(key)) r.keys = [...r.keys, key];
  });
  // Keep the badges on screen current (without redrawing a playing exercise).
  document.querySelectorAll(`[data-badge="${id}"]`).forEach((el) => { el.textContent = practiceBadge(id); });
  document.querySelectorAll(`[data-log="${id}"]`).forEach((el) => { el.textContent = practiceLog(id); });
}
// Progress kept on this device before it synced: move it to the learner once.
function migrateLocalProgress() {
  // A study key chosen on this device before it synced: share it once.
  try {
    const local = JSON.parse(localStorage.getItem(STUDY_KEY)) || {};
    const rec = state.study[learnerKey()];
    if (local.key && local.key !== 'own' && !(rec && rec.prefs)) { learner().prefs = { key: local.key, at: Date.now() }; save(); }
  } catch (e) { /* ignore */ }
  const st = studyState();
  if (!st.done || !Object.keys(st.done).length) return;
  for (const [id, t] of Object.entries(st.done)) {
    if (!lessonRec(id).doneAt) updateLesson(id, (r) => { r.done = true; r.doneAt = t; });
  }
  setStudy({ done: {} });
}
function practiceBadge(id) {
  const r = lessonRec(id);
  const parts = [];
  if (r.maxTempo) parts.push(`♩=${r.maxTempo}`);
  if (r.keys && r.keys.length > 1) parts.push(`${r.keys.length}/12 keys`);
  if (r.days && r.days.length) parts.push(`${r.days.length} day${r.days.length > 1 ? 's' : ''}`);
  if (r.last) parts.push(agoText(r.last));
  return parts.join(' · ');
}
function agoText(t) {
  const d = Math.floor((Date.now() - t) / 864e5);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
}

// A lesson's example or exercise in the study key (if one is chosen).
function inStudyKey(p) {
  const key = studyState().key;
  if (!key || key === 'own' || key === p.keySig) return p;
  return { ...p, measures: transposeMeasures(p.measures, p.keySig, key), keySig: key };
}
const exerciseOf = (lessonId) => state.phrases.find((x) => x.category === 'study' && x.lesson === lessonId);

function renderStudy(list) {
  migrateLocalProgress();
  const st = studyState();
  const doneCount = LESSONS.filter((l) => isDone(l.id)).length;
  // Lessons done but not practised for a week: time to review.
  const stale = LESSONS.filter((l) => isDone(l.id) && Date.now() - (lessonRec(l.id).last || lessonRec(l.id).doneAt || 0) > 7 * 864e5)
    .sort((a, b) => (lessonRec(a.id).last || 0) - (lessonRec(b.id).last || 0)).slice(0, 4);
  const changeLearner = () => {
    const name = prompt('Your name for the course. Use the same name on all your devices; anyone else sharing this collection picks their own.', learnerName());
    if (name && name.trim()) { try { localStorage.setItem(LEARNER_KEY, name.trim()); } catch (e) { /* ignore */ } renderAll(); }
  };
  const keySel = h('select', { class: 'study-key', 'aria-label': 'Study key' },
    h('option', { value: 'own', selected: st.key === 'own' }, 'Each lesson in its own key'),
    ...KEY_SIGS.map((k) => h('option', { value: k.key, selected: st.key === k.key }, `Everything in ${k.label.split(' / ')[0]}`)));
  keySel.addEventListener('change', () => { setStudy({ key: keySel.value }); renderAll(); });
  list.append(h('section', { class: 'study-head' },
    h('h2', {}, 'Bebop lines, step by step'),
    h('p', { class: 'muted' }, 'Ten units, from swing 8ths and chord tones to complete phrases. Each lesson: the idea, an example to hear, an exercise to write, a check of your line, and practice steps.'),
    h('div', { class: 'study-bar' },
      h('div', { class: 'study-progress' }, h('i', { style: `width:${Math.round((doneCount / LESSONS.length) * 100)}%` })),
      h('span', {}, `${doneCount} of ${LESSONS.length} lessons done`),
      h('label', { class: 'study-key-wrap' }, 'Study key:', keySel),
      h('span', { class: 'study-learner' }, 'Learner: ', h('b', {}, learnerName()), ' ', h('button', { class: 'link-btn', onclick: changeLearner }, 'change'))),
    stale.length ? h('div', { class: 'study-review' }, h('b', {}, '🔁 Time to review: '),
      ...stale.map((l) => h('button', { class: 'btn', onclick: () => { setStudy({ open: l.id }); renderAll(); } }, `${l.id} ${l.title} · ${lessonRec(l.id).last ? agoText(lessonRec(l.id).last) : 'not practised yet'}`))) : null));
  for (const u of UNITS) {
    const done = u.lessons.filter((l) => isDone(l.id)).length;
    const unit = h('section', { class: 'study-unit' },
      h('h3', {}, `Unit ${u.id.slice(1)} · ${u.title}`, h('span', { class: 'tab-count' }, `${done}/${u.lessons.length}`)));
    for (const l of u.lessons) {
      const isOpen = st.open === l.id;
      unit.append(h('button', {
        class: 'study-lesson' + (isOpen ? ' open' : '') + (isDone(l.id) ? ' done' : ''),
        'aria-expanded': isOpen ? 'true' : 'false',
        onclick: () => { setStudy({ open: isOpen ? null : l.id }); renderAll(); },
      }, h('span', { class: 'sl-mark' }, isDone(l.id) ? '✓' : '○'), h('span', { class: 'sl-id' }, l.id), l.title,
        h('span', { class: 'sl-badge', 'data-badge': l.id }, practiceBadge(l.id))));
      if (isOpen) unit.append(lessonPanel(l, st));
    }
    list.append(unit);
  }
}

function lessonPanel(l, st) {
  const oneKey = st.key && st.key !== 'own';
  const T = (txt) => inKeyText(txt, l.keySig, st.key); // note and chord names in the study key
  const ex = inStudyKey(exampleFor(l));
  // Example: notation (with Analyse colours) and a play button.
  const exHost = h('div', { class: 'stave-host study-ex' });
  const playBtn = h('button', { class: 'play study-ex-play', 'aria-label': 'Play the example', html: ICONS.play });
  const exPhrase = { ...ex, id: `example-${l.id}` };
  playBtn.addEventListener('click', () => {
    if (player.currentId === exPhrase.id && player.state === 'playing') return player.stop();
    player.play(exPhrase, {
      onState: (stt) => setPlayIcon(playBtn, stt),
      onNote: () => {},
      onError: toast,
    });
  });
  requestAnimationFrame(() => {
    try { renderPhrase(exHost, exPhrase, { width: exHost.clientWidth, degrees: true, analysis: analysePhrase(exPhrase) }); } catch (e) { console.error(e); }
  });

  // Exercise: the student's own lick for this lesson.
  const exPhraseOwn = exerciseOf(l.id);
  let exercise;
  if (exPhraseOwn) {
    exercise = h('div', { class: 'study-exercise' }, buildCard(exPhraseOwn));
  } else {
    exercise = h('div', { class: 'study-exercise empty' },
      h('p', {}, `Chords: ${inStudyKey(exerciseFor(l, 'x')).measures.map((m) => m.chords.filter(Boolean).map(chordText).join(' ')).join(' | ')}`),
      h('button', { class: 'btn primary', onclick: () => startExercise(l) }, '✎ Start the exercise'));
  }

  // Checks.
  const results = checkResults.get(l.id);
  const checkList = h('ul', { class: 'study-checks' },
    ...(results || l.checks.map(() => null)).map((r, k) => {
      if (!r) return h('li', { class: 'todo' }, h('span', { class: 'ck' }, '○'), checkLabel(l, k));
      return h('li', { class: r.ok ? 'ok' : 'no' }, h('span', { class: 'ck' }, r.ok ? '✓' : '✗'), r.label, h('span', { class: 'muted' }, ` · ${r.detail}`));
    }));
  const idx = LESSONS.findIndex((x) => x.id === l.id);
  const next = LESSONS[idx + 1];
  const prev = LESSONS[idx - 1];
  const allOk = results && results.every((r) => r.ok);
  return h('div', { class: 'lesson' },
    h('p', { class: 'lesson-goal' }, h('b', {}, 'Goal: '), T(l.goal)),
    ...l.text.map((t) => h('p', {}, T(t))),
    h('p', { class: 'muted' }, h('b', {}, 'Listen for: '), T(l.listen)),
    h('p', { class: 'lesson-key' }, oneKey
      ? `Key: ${rootLabelOf(st.key)} (your study key)`
      : `Key: ${rootLabelOf(exampleFor(l).keySig)}${exampleFor(l).keySig !== l.keySig ? ` for the example, ${rootLabelOf(l.keySig)} for the exercise` : ''} (each lesson in its own key). To study everything in one key, change "Study key" at the top.`),
    h('div', { class: 'lesson-block' },
      h('div', { class: 'lb-head' }, playBtn, h('b', {}, 'Example'), h('span', { class: 'muted' }, ' (colours: Analyse)')),
      exHost),
    h('div', { class: 'lesson-block' },
      h('div', { class: 'lb-head' }, h('b', {}, 'Your turn'), h('span', { class: 'muted' }, ' Write a line that meets the checks below. Analyse and the What next? coach are on to help.')),
      exercise),
    h('div', { class: 'lesson-block' },
      h('div', { class: 'lb-head' }, h('b', {}, 'Checks'),
        h('button', { class: 'btn primary', disabled: !exPhraseOwn, onclick: () => checkLesson(l) }, 'Check my line')),
      checkList,
      allOk ? h('p', { class: 'study-pass' }, '🎉 Lesson complete!') : null),
    h('div', { class: 'lesson-block' },
      h('div', { class: 'lb-head' }, h('b', {}, 'Practice'), h('span', { class: 'muted', 'data-log': l.id }, practiceLog(l.id))),
      h('ul', { class: 'study-practice' }, ...l.practice.map((t) => h('li', {}, oneKey && /12 keys|in every key|3 minor keys|B♭ and C/.test(t) ? `(Optional) ${T(t)}` : T(t))))),
    h('div', { class: 'lesson-nav' },
      prev ? h('button', { class: 'btn', onclick: () => { setStudy({ open: prev.id }); renderAll(); } }, `← ${prev.id}`) : h('span'),
      h('button', { class: 'btn', onclick: () => { setDone(l.id, !isDone(l.id)); renderAll(); } }, isDone(l.id) ? 'Mark as not done' : 'Mark as done'),
      next ? h('button', { class: 'btn primary', onclick: () => { setStudy({ open: next.id }); renderAll(); window.scrollTo({ top: 0 }); } }, `Next: ${next.id} ${next.title} →`) : h('span')));
}

function practiceLog(id) {
  const r = lessonRec(id);
  if (!r.days || !r.days.length) return 'Not practised yet: playing, writing or checking the exercise is logged here.';
  const keys = (r.keys || []).map((k) => k.replace('b', '♭').replace('#', '♯'));
  return `Practised on ${r.days.length} day${r.days.length > 1 ? 's' : ''}, last ${agoText(r.last)}` +
    (r.maxTempo ? ` · fastest ♩=${r.maxTempo}` : '') +
    (keys.length ? ` · keys: ${keys.length}/12 (${keys.join(' ')})` : '');
}

const rootLabelOf = (k) => k.replace('b', '♭').replace('#', '♯');

function checkLabel(l, k) {
  // Labels without results: run the checks on an empty line just for the wording.
  const r = runChecks({ ...exerciseFor(l, 'x'), measures: exerciseFor(l, 'x').measures }, l);
  return r[k].label;
}

function startExercise(l) {
  const p = inStudyKey(exerciseFor(l, uid()));
  state.phrases.push(p);
  save();
  state.editingId = p.id;
  clearSelection();
  renderAll();
  toast('Write your line here, then press Check my line.');
}

function checkLesson(l) {
  const p = exerciseOf(l.id);
  if (!p) return;
  const results = runChecks(p, l);
  checkResults.set(l.id, results);
  logPractice(l.id);
  if (results.every((r) => r.ok)) {
    if (!isDone(l.id)) setDone(l.id, true);
    toast(`Lesson ${l.id} complete! 🎷`);
  } else {
    toast(`${results.filter((r) => !r.ok).length} check(s) to go. Analyse and the coach can help.`);
  }
  renderAll();
}

// ---------------------------------------------------------------- theory

const THEORY_KEY = 'jazzlicks.theory';
function theoryPrefs() {
  try { return { root: 'C', chord: 'maj7', ext: false, scaleRoot: 'C', scale: 'dorian', key: 'C', minor: false, ...(JSON.parse(localStorage.getItem(THEORY_KEY)) || {}) }; } catch (e) { return { root: 'C', chord: 'maj7', ext: false, scaleRoot: 'C', scale: 'dorian', key: 'C', minor: false }; }
}
function setTheory(patch) {
  try { localStorage.setItem(THEORY_KEY, JSON.stringify({ ...theoryPrefs(), ...patch })); } catch (e) { /* ignore */ }
}

// A small playable staff for theory demos.
function theoryStaff(phrase) {
  const host = h('div', { class: 'stave-host theory-staff' });
  const btn = h('button', { class: 'play', 'aria-label': 'Play', html: ICONS.play });
  btn.addEventListener('click', () => {
    if (player.currentId === phrase.id && player.state === 'playing') return player.stop();
    player.play(phrase, { onState: (st) => setPlayIcon(btn, st), onNote: () => {}, onError: toast });
  });
  requestAnimationFrame(() => {
    try { renderPhrase(host, phrase, { width: host.clientWidth, degrees: true, analysis: phrase.analyse ? analysePhrase(phrase) : null }); } catch (e) { console.error(e); }
  });
  return h('div', { class: 'theory-demo-staff' }, btn, host);
}

function noteObj(n, dur = '8') {
  return { rest: false, step: n.step, alter: n.alter, oct: n.oct, dur, dots: 0, tie: false };
}
// Notes into bars of `per` slots each (8ths by default), padding with rests.
function barsFrom(notes, chordSym, dur = '8') {
  const per = dur === 'q' ? 4 : 8;
  const measures = [];
  for (let k = 0; k < notes.length || !measures.length; k += per) {
    measures.push({ chords: [measures.length === 0 ? chordSym : null, null], notes: notes.slice(k, k + per).map((n) => noteObj(n, dur)) });
  }
  return measures;
}
const rootSelect = (value, onChange) => {
  const sel = h('select', { class: 'theory-sel', 'aria-label': 'Root' }, ...ROOTS.map((r) => h('option', { value: r, selected: r === value }, rootLabel(r))));
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
};
function playNotes(midis, gap = 220) {
  midis.forEach((m, k) => setTimeout(() => previewNote(m, 'piano'), k * gap));
}

function theoryDemo(d, rerender = () => renderAll()) {
  const tp = theoryPrefs();
  if (d.type === 'intervals') {
    return h('table', { class: 'theory-table' },
      h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Half steps'), h('th', {}, 'Interval'), h('th', {}, 'As a chord degree'))),
      h('tbody', {}, ...INTERVALS.map(([n, name, degName]) => h('tr', {},
        h('td', {}, h('button', { class: 'mini-play', 'aria-label': `Play ${name}`, onclick: () => playNotes([60, 60 + n], 380) }, '▶')),
        h('td', {}, String(n)), h('td', {}, name), h('td', {}, degName)))));
  }
  if (d.type === 'chord') {
    const root = d.root && !tp.touchedChord ? d.root : tp.root;
    const id = d.quality && !tp.touchedChord ? d.quality : tp.chord;
    const c = CHORDS.find((x) => x.id === id) || CHORDS[0];
    const tones = [...c.tones, ...(tp.ext || c.id === '7alt' ? c.ext : [])];
    const sp = readableRoot(root, tones); // e.g. F♯ø rather than G♭ø
    const notes = tones.map(([semis, gen, label]) => ({ ...spell(sp, semis, gen), label }));
    const sym = c.id === 'dim7' ? null : { root: sp, quality: c.quality || c.id };
    const phrase = { id: `theory-chord`, title: '', keySig: 'C', tempo: 100, instrument: 'piano', style: 'swing', chords: 'held', bass: false, drums: false, loop: false, degrees: true, measures: barsFrom(notes, sym, notes.length <= 4 ? 'q' : '8') };
    const qSel = h('select', { class: 'theory-sel', 'aria-label': 'Chord type' }, ...CHORDS.map((x) => h('option', { value: x.id, selected: x.id === c.id }, x.label)));
    qSel.addEventListener('change', () => { setTheory({ chord: qSel.value, root, touchedChord: true }); rerender(); });
    const ext = h('input', { type: 'checkbox', checked: !!tp.ext, onchange: (e) => { setTheory({ ext: e.target.checked, root, chord: c.id, touchedChord: true }); rerender(); } });
    return h('div', { class: 'theory-demo' },
      h('div', { class: 'theory-ctl' }, h('b', {}, 'Chord explorer'),
        rootSelect(root, (v) => { setTheory({ root: v, chord: c.id, touchedChord: true }); rerender(); }), qSel,
        c.ext.length && c.id !== '7alt' ? h('label', { class: 'check' }, ext, 'Show tensions') : null,
        h('button', { class: 'btn', onclick: () => notes.forEach((n) => previewNote(n.midi, 'piano')) }, 'Play as a chord')),
      h('div', { class: 'theory-notes' }, ...notes.map((n) => h('span', { class: 'cn' }, `${noteLabel(n)} `, h('small', {}, n.label)))),
      (tp.ext || c.id === '7alt') && ['maj7', '7'].includes(c.id)
        ? h('p', { class: 'muted' }, `Why ♯11 and not 11: on ${c.id === 'maj7' ? 'maj7' : 'dominant 7'} chords the natural 11 sits a half step above the major 3rd and clashes (an "avoid note": fine passing, not held). The ♯11 is the usable colour (${c.id === 'maj7' ? 'Lydian' : 'Lydian dominant'}). On m7 and ø chords the natural 11 is used.`)
        : null,
      theoryStaff(phrase));
  }
  if (d.type === 'scale') {
    const root = d.root && !tp.touchedScale ? d.root : tp.scaleRoot;
    const sid = d.scale && !tp.touchedScale ? d.scale : tp.scale;
    const sc = SCALES.find((x) => x.id === sid) || SCALES[1];
    const sp = readableRoot(root, sc.notes);
    const up = [...sc.notes.map(([semis, gen]) => spell(sp, semis, gen)), spell(sp, 12, 7)];
    const all = [...up, ...up.slice(0, -1).reverse()];
    const sym = { root: sp, quality: sc.chord };
    const phrase = { id: 'theory-scale', title: '', keySig: 'C', tempo: 130, instrument: 'piano', style: 'swing', chords: 'held', bass: false, drums: false, loop: false, degrees: true, measures: barsFrom(all, sym) };
    const sSel = h('select', { class: 'theory-sel', 'aria-label': 'Scale' }, ...SCALES.map((x) => h('option', { value: x.id, selected: x.id === sc.id }, x.label)));
    sSel.addEventListener('change', () => { setTheory({ scale: sSel.value, scaleRoot: root, touchedScale: true }); rerender(); });
    return h('div', { class: 'theory-demo' },
      h('div', { class: 'theory-ctl' }, h('b', {}, 'Scale explorer'),
        rootSelect(root, (v) => { setTheory({ scaleRoot: v, scale: sc.id, touchedScale: true }); rerender(); }), sSel),
      h('p', { class: 'muted' }, `Use: ${sc.use}`),
      h('div', { class: 'theory-notes' }, ...up.slice(0, -1).map((n) => h('span', { class: 'cn' }, noteLabel(n)))),
      theoryStaff(phrase));
  }
  if (d.type === 'diatonic') {
    const rows = tp.minor ? DIATONIC_MINOR : DIATONIC_MAJOR;
    const symbol = { maj7: 'maj7', m7: 'm7', 7: '7', m7b5: 'ø' };
    const keySel = rootSelect(tp.key, (v) => { setTheory({ key: v }); rerender(); });
    const mode = h('div', { class: 'seg seg-small' },
      h('button', { class: tp.minor ? '' : 'on', onclick: () => { setTheory({ minor: false }); rerender(); } }, 'Major key'),
      h('button', { class: tp.minor ? 'on' : '', onclick: () => { setTheory({ minor: true }); rerender(); } }, 'Minor key'));
    return h('div', { class: 'theory-demo' },
      h('div', { class: 'theory-ctl' }, h('b', {}, 'Chords in the key of'), keySel, mode),
      h('table', { class: 'theory-table' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Degree'), h('th', {}, 'Chord'), h('th', {}, 'Function'))),
        h('tbody', {}, ...rows.map((r) => {
          const rootNote = spell(tp.key, r.deg, r.gen, 3);
          const ch = CHORDS.find((x) => x.id === r.q);
          const name = `${noteLabel(rootNote)}${symbol[r.q]}`;
          const rootName = `${rootNote.step}${rootNote.alter === -1 ? 'b' : rootNote.alter === 1 ? '#' : ''}`;
          const midis = ch.tones.map(([semis, gen]) => spell(rootName, semis, gen, 4).midi);
          return h('tr', {},
            h('td', {}, h('button', { class: 'mini-play', 'aria-label': `Play ${name}`, onclick: () => playNotes(midis, 160) }, '▶')),
            h('td', {}, r.rn), h('td', {}, h('b', {}, name)), h('td', {}, r.fn));
        }))));
  }
  if (d.type === 'line') {
    const phrase = { ...phraseFrom(`theory-line-${d.chords}`, d.chords, d.notes, d.key || (d.chords.includes('Gm7') ? 'F' : 'C')), analyse: true };
    return h('div', { class: 'theory-demo' }, theoryStaff(phrase));
  }
  return null;
}

function renderTheory(list) {
  const q = searchQuery.trim().toLowerCase();
  const shown = CHAPTERS.filter((c) => !q || chapterText(c).includes(q));
  list.append(h('section', { class: 'study-head' },
    h('h2', {}, 'Theory'),
    h('p', { class: 'muted' }, 'The harmony, scales and line-building behind everything in the app. Press ▶ on any example; the explorers work in every key. Each chapter links to the Study lessons that practise it.'),
    h('nav', { class: 'theory-toc' }, ...CHAPTERS.map((c, k) => h('a', { href: `#theory-${c.id}`, onclick: (e) => { e.preventDefault(); const t = document.getElementById(`theory-${c.id}`); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, `${k + 1}. ${c.title}`)))));
  if (!shown.length) list.append(h('div', { class: 'empty' }, h('p', {}, `Nothing in Theory matches “${searchQuery.trim()}”.`)));
  for (const c of shown) list.append(buildChapter(c));
}

// One Theory chapter (also used in the pop-up opened from the coach and generator).
function buildChapter(c, rerender = () => renderAll(), onStudy = null) {
  {
    const n = CHAPTERS.indexOf(c) + 1;
    const sec = h('section', { class: 'theory-chapter', id: `theory-${c.id}` }, h('h3', {}, `${n}. ${c.title}`));
    for (const b of c.blocks) {
      if (b.p) sec.append(h('p', {}, b.p));
      else if (b.ul) sec.append(h('ul', {}, ...b.ul.map((t) => h('li', {}, t))));
      else if (b.table) {
        sec.append(h('table', { class: 'theory-table' },
          h('thead', {}, h('tr', {}, ...b.table.head.map((x) => h('th', {}, x)))),
          h('tbody', {}, ...b.table.rows.map((r) => h('tr', {}, ...r.map((x) => h('td', {}, x)))))));
      } else if (b.demo) sec.append(theoryDemo(b.demo, rerender));
      else if (b.study) {
        sec.append(h('div', { class: 'theory-study' }, h('span', { class: 'muted' }, 'Practise it in Study:'),
          ...b.study.map((id) => {
            const l = LESSONS.find((x) => x.id === id);
            return l ? h('button', { class: 'btn', onclick: () => { if (onStudy) onStudy(); setStudy({ open: id }); setTab('study'); } }, `${l.id} ${l.title}`) : null;
          })));
      }
    }
    return sec;
  }
}

// Theory chapter in a pop-up, so the coach and generator keep their place.
function openTheory(id) {
  const c = CHAPTERS.find((x) => x.id === id);
  if (!c) return;
  const back = h('div', { class: 'modal-backdrop', onclick: (e) => { if (e.target === back) back.remove(); } });
  const box = h('div', { class: 'modal theory-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': c.title });
  const fill = () => {
    box.replaceChildren(
      h('button', { class: 'modal-close', 'aria-label': 'Close', onclick: () => back.remove() }, '×'),
      buildChapter(c, fill, () => back.remove()),
      h('div', { class: 'modal-actions' },
        h('button', { class: 'btn', onclick: () => { back.remove(); setTab('theory'); requestAnimationFrame(() => { const t = document.getElementById(`theory-${c.id}`); if (t) t.scrollIntoView({ block: 'start' }); }); } }, 'Open in the Theory tab'),
        h('button', { class: 'btn primary', onclick: () => back.remove() }, 'Back')));
  };
  fill();
  back.append(box);
  document.body.append(back);
}
const theoryLink = (id) => {
  const c = CHAPTERS.find((x) => x.id === id);
  return h('button', { class: 'theory-link', title: `Theory: ${c ? c.title : ''}`, 'aria-label': `Theory: ${c ? c.title : ''}`, onclick: (e) => { e.stopPropagation(); e.preventDefault(); openTheory(id); } }, '📖');
};

// ---------------------------------------------------------------- keyboard

document.addEventListener('keydown', (e) => {
  const t = e.target;
  const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  if (e.key === 'Escape') {
    if (picker) return closeChordPicker();
    if (selMenu) return closeSelMenu();
    if (typing) return t.blur();
    if (state.sel || state.area) { clearSelection(); const p = editing(); return p && changed(p, false); }
    if (state.editingId) return setEditing(null);
    return;
  }
  if (typing) return;
  const p = editing();
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    return undo();
  }
  if (p && (e.ctrlKey || e.metaKey) && ['c', 'v', 'd', 'a'].includes(e.key.toLowerCase())) {
    e.preventDefault();
    const k = e.key.toLowerCase();
    if (k === 'c') return copySelection();
    if (k === 'v') return pasteClipboard();
    if (k === 'd') return duplicateSelection();
    if (k === 'a') {
      const list = flatIndex(p);
      if (!list.length) return;
      state.sel = list[0];
      state.selEnd = list.length > 1 ? list[list.length - 1] : null;
      areaFromSel(p);
      return changed(p, false);
    }
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === ' ') {
    const id = state.editingId || (player.currentId) || (state.phrases[0] && state.phrases[0].id);
    if (id) { e.preventDefault(); togglePlay(id); }
    return;
  }
  if (!p) return;
  const key = e.key;
  const handled = () => e.preventDefault();
  if (/^[a-g]$/i.test(key)) { handled(); return typeLetter(key.toUpperCase()); }
  if (/^[1-5]$/.test(key)) { handled(); return setDuration(DURATIONS[Number(key) - 1]); }
  switch (key) {
    case 'ArrowUp': handled(); return movePitch(1, e.shiftKey);
    case 'ArrowDown': handled(); return movePitch(-1, e.shiftKey);
    case 'ArrowLeft': handled(); return e.shiftKey ? extendSel(-1) : moveSel(-1);
    case 'ArrowRight': handled(); return e.shiftKey ? extendSel(1) : moveSel(1);
    case 'Backspace': case 'Delete': handled(); return deleteSelected();
    case '.': handled(); return toggleDot();
    case 'r': case 'R': case '0': handled(); return toggleRest();
    case 't': case 'T': handled(); return toggleTie();
    case '/': handled(); return toggleTrip();
    case '+': case '=': case '#': handled(); return setAlter(1);
    case '-': case '_': handled(); return setAlter(-1);
    case 'n': case 'N': handled(); return setAlter(0);
    default:
  }
});

// ---------------------------------------------------------------- import / export

function exportLicks() {
  const blob = new Blob([JSON.stringify({ version: 1, phrases: state.phrases }, null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `jazzlicks-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function validPhrase(p) {
  return p && Array.isArray(p.measures) && p.measures.length >= 1 && p.measures.length <= MAX_MEASURES
    && p.measures.every((m) => Array.isArray(m.notes) && m.notes.every((n) => DURATIONS.includes(n.dur) && (n.rest || STEPS.includes(n.step))));
}

function importLicks(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      const list = (Array.isArray(data) ? data : data.phrases || []).filter(validPhrase);
      if (!list.length) return toast('No licks found in that file.');
      for (const p of list) {
        p.id = uid();
        p.measures.forEach((m) => { m.chords = Array.isArray(m.chords) ? [m.chords[0] || null, m.chords[1] || null] : [null, null]; });
        state.phrases.push({ ...newPhrase(), ...p });
      }
      save();
      renderAll();
      toast(`Imported ${list.length} lick${list.length > 1 ? 's' : ''}.`);
    } catch (e) {
      toast('That file isn\'t a JazzLicks export.');
    }
  };
  reader.readAsText(file);
}

// ---------------------------------------------------------------- sync UI

const SYNC_LABELS = {
  off: 'Sync', idle: 'Synced', ok: 'Synced', pending: 'Saving…', syncing: 'Syncing…', offline: 'Offline', error: 'Sync problem',
};

function showSyncStatus(st) {
  const btn = $('#sync-btn');
  btn.dataset.state = st;
  $('.sync-label', btn).textContent = SYNC_LABELS[st] || 'Sync';
  btn.title = st === 'off' ? 'Sync your licks between devices' : `Sync: ${SYNC_LABELS[st]}`;
  refreshSyncDialog();
}

let syncDialog = null;

function timeAgo(t) {
  if (!t) return 'not yet';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return `${s} seconds ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(t).toLocaleString();
}

function openSyncDialog() {
  closeSyncDialog();
  syncDialog = h('div', { class: 'modal-backdrop', onclick: (e) => { if (e.target === syncDialog) closeSyncDialog(); } },
    h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Sync' }));
  document.body.append(syncDialog);
  refreshSyncDialog();
}

function closeSyncDialog() {
  if (syncDialog) syncDialog.remove();
  syncDialog = null;
}

function appendAll(el, ...children) {
  el.append(...children.filter(Boolean));
}

function refreshSyncDialog() {
  if (!syncDialog) return;
  const box = $('.modal', syncDialog);
  const info = syncInfo();
  const focusedInput = box.querySelector('input:focus');
  if (focusedInput) return; // don't wipe what the user is typing
  box.innerHTML = '';
  const close = h('button', { class: 'modal-close', 'aria-label': 'Close', onclick: closeSyncDialog }, '×');
  const error = info.detail && (info.status === 'error' || info.status === 'off')
    ? h('p', { class: 'modal-error' }, info.detail) : null;

  if (!info.on) {
    const input = h('input', { type: 'password', class: 'token-input', placeholder: 'Paste your key or sync link', autocomplete: 'off', spellcheck: 'false' });
    const connectBtn = h('button', {
      class: 'btn primary',
      onclick: async () => {
        connectBtn.disabled = true;
        connectBtn.textContent = 'Connecting…';
        try {
          await connect(input.value);
          toast('Sync is on.');
        } catch (e) { /* message shown via status */ }
        input.blur();
        refreshSyncDialog();
      },
    }, 'Connect');
    appendAll(box, close,
      h('h2', {}, 'Sync between your devices'),
      h('p', {}, 'Your licks are stored in a private gist (a small private file) on your GitHub account, so your phone and computer always show the same licks.'),
      h('ol', { class: 'steps' },
        h('li', {},
          h('a', { href: 'https://github.com/settings/tokens/new?scopes=gist&description=JazzLicks%20sync', target: '_blank', rel: 'noopener' }, 'Create a GitHub key'),
          ' (opens GitHub). The ', h('b', {}, 'gist'), ' box is already ticked — leave everything else. Set ', h('b', {}, 'Expiration'), ' to “No expiration”, then press ', h('b', {}, 'Generate token'), ' and copy it.'),
        h('li', {}, 'Paste it here:', h('div', { class: 'token-row' }, input, connectBtn))),
      error,
      h('p', { class: 'muted' }, 'Already set up on another device? Open the sync link from that device instead — no key needed.'));
    return;
  }

  const copyBtn = h('button', {
    class: 'btn',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(info.link);
        toast('Link copied. Send it to yourself and open it on your other device.');
      } catch (e) {
        prompt('Copy this link:', info.link);
      }
    },
  }, 'Copy link');
  const shareBtn = navigator.share ? h('button', {
    class: 'btn',
    onclick: () => navigator.share({ title: 'JazzLicks sync link', url: info.link }).catch(() => {}),
  }, 'Share…') : null;

  // The key was refused (expired or deleted): let a new one be pasted right here.
  let renew = null;
  if (info.status === 'error' && /key/i.test(info.detail || '')) {
    const input = h('input', { type: 'password', class: 'token-input', placeholder: 'Paste your new key', autocomplete: 'off', spellcheck: 'false' });
    const btn = h('button', {
      class: 'btn primary',
      onclick: async () => {
        btn.disabled = true;
        btn.textContent = 'Connecting…';
        try {
          await connect(input.value);
          toast('New key saved. Sync is working again. Send your devices and friend the new link (Copy link).');
        } catch (e) { /* message shown via status */ }
        input.blur();
        refreshSyncDialog();
      },
    }, 'Use this key');
    renew = h('div', { class: 'renew' },
      h('p', {}, h('a', { href: 'https://github.com/settings/tokens/new?scopes=gist&description=JazzLicks%20sync', target: '_blank', rel: 'noopener' }, 'Create a new GitHub key'),
        ' (gist is already ticked; set Expiration to “No expiration”), then paste it here. Your licks stay as they are.'),
      h('div', { class: 'token-row' }, input, btn));
  }

  appendAll(box, close,
    h('h2', {}, 'Sync is on'),
    h('p', {}, `Connected to GitHub as `, h('b', {}, info.login || '?'), `. Last synced: ${timeAgo(info.lastSync)}.`),
    error,
    renew,
    h('h3', {}, 'Add another device, or share with a friend'),
    h('p', {}, 'Open this link on your other device, or send it to a friend. Everyone who opens it shares this collection: you all see, add and edit the same licks.'),
    h('div', { class: 'link-row' }, copyBtn, shareBtn),
    h('p', { class: 'muted' }, 'The link contains your GitHub key, so only share it with people you trust. You can cancel it any time by deleting the key on GitHub.'),
    h('div', { class: 'modal-actions' },
      h('button', { class: 'btn danger-btn', onclick: () => { disconnect(); toast('Sync turned off on this device. Your licks stay here.'); refreshSyncDialog(); } }, 'Turn off on this device'),
      h('button', { class: 'btn primary', onclick: () => syncNow().then(refreshSyncDialog) }, 'Sync now')));
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && syncDialog) closeSyncDialog();
}, true);

// ---------------------------------------------------------------- boot

// The chat assistant's view of the app (see assistant.js).
function assistantApi() {
  // Items in the order the tab shows them: ungrouped first, then each group and its subgroups.
  const ordered = (tab, filtered = false) => {
    const q = filtered ? searchQuery.trim().toLowerCase() : '';
    const view = filtered && tab === activeTab ? groupView() : '';
    const out = [];
    const walk = (node) => { out.push(...node.items); for (const c of node.children.values()) walk(c); };
    walk(groupTree(state.phrases.filter((p) => categoryOf(p) === tab && matches(p, q) && inView(p, view))));
    return out;
  };
  const show = (id, edit) => {
    const p = byId(id);
    if (!p) return;
    const cat = categoryOf(p);
    if (activeTab !== cat || searchQuery || (groupView() && groupView() !== (p.group || NO_GROUP))) {
      searchQuery = ''; $('#search').value = '';
      groupViews[cat] = '';
      setTab(cat);
    }
    if (edit) setEditing(id);
    const ref = cards.get(id);
    if (ref) {
      ref.el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      ref.el.classList.add('flash');
      setTimeout(() => ref.el.classList.remove('flash'), 1600);
    }
  };
  return {
    phrases: () => state.phrases,
    ordered,
    categoryOf,
    byId,
    newPhrase,
    snapshot,
    add(p) {
      state.phrases.unshift(p);
      save();
      renderAll();
    },
    changed(p) {
      save();
      rebuildCard(p.id);
      restartIfPlaying(p.id);
    },
    show,
    play(id) {
      const p = byId(id);
      if (!p) return;
      if (player.currentId === id && player.state === 'playing') return;
      show(id, false);
      togglePlay(id);
    },
    stop() { if (player.state !== 'stopped') player.stop(); },
    studyKey: () => studyState().key,
    lessonDone: (id) => isDone(id),
    showLesson(id) { setStudy({ open: id }); setTab('study'); },
    openTab(tab) { if (activeTab !== tab) setTab(tab); },
    // Open a lesson and play its example (or the user's exercise for it). Returns what happened.
    playLesson(id, part = 'example') {
      setStudy({ open: id });
      setTab('study');
      return new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const btn = part === 'exercise'
            ? document.querySelector('.study-exercise .lick .play')
            : document.querySelector('.study-ex-play');
          if (!btn) { resolve(part === 'exercise' ? 'none' : 'missing'); return; }
          btn.scrollIntoView({ block: 'center', behavior: 'smooth' });
          if (player.state === 'playing') player.stop();
          btn.click();
          resolve('playing');
        }));
      });
    },
    view() {
      const ed = state.editingId && byId(state.editingId);
      const pl = player.currentId && player.state === 'playing' && byId(player.currentId);
      const st = studyState();
      return {
        tab: activeTab, group: groupView() === NO_GROUP ? '(no group)' : groupView(), search: searchQuery,
        editing: ed ? { id: ed.id, title: ed.title } : null,
        sel: ed && state.sel ? state.sel : null,
        playing: pl ? { id: pl.id, title: pl.title } : null,
        lesson: st.open, studyKey: st.key,
        items: activeTab === 'study' || activeTab === 'theory' || activeTab === 'ear' ? [] : ordered(activeTab, true).map((p) => ({ id: p.id, title: p.title || '(untitled)' })),
      };
    },
  };
}

function boot() {
  backupOnce();
  load();
  if (seedCats(state) | seedCatsNotes(state) | seedOriginals(state)) save();
  $('#new-lick').addEventListener('click', () => addPhrase());
  $('#group-view').addEventListener('change', (e) => setGroupView(e.target.value));
  const search = $('#search');
  let searchTimer = null;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { searchQuery = search.value; renderAll(); }, 150);
  });
  const headerMenu = $('#header-menu');
  const closeHeaderMenu = () => headerMenu.removeAttribute('open');
  $('#export').addEventListener('click', () => { closeHeaderMenu(); exportLicks(); });
  const fileInput = $('#import-file');
  $('#import').addEventListener('click', () => { closeHeaderMenu(); fileInput.click(); });
  document.addEventListener('pointerdown', (e) => {
    document.querySelectorAll('details.menu[open]').forEach((d) => { if (!d.contains(e.target)) d.removeAttribute('open'); });
  });
  fileInput.addEventListener('change', () => {
    if (fileInput.files[0]) importLicks(fileInput.files[0]);
    fileInput.value = '';
  });
  renderAll();

  $('#sync-btn').addEventListener('click', openSyncDialog);
  initAssistant(assistantApi());
  initSync({
    getData: syncData,
    applyData: applySynced,
    onStatus: showSyncStatus,
    onMessage: (msg) => { toast(msg); refreshSyncDialog(); },
  });

  let lastWidth = window.innerWidth;
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth;
      closeChordPicker();
      drawAllStaves();
    }, 150);
  });

  // Start fetching sounds after the first interaction so the first play is quick.
  document.addEventListener('pointerdown', () => warmUp('piano'), { once: true });

  // Redraw once the chord font has loaded (it affects chord symbol widths).
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(drawAllStaves);
}

boot();
