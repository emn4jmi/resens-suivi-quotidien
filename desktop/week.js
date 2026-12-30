// Ma semaine : menu personnel (projets → tâches), calendrier hebdomadaire et panneau de saisie.
// Chargé après renderer.js, dont il réutilise l'état (user, serverUrl…) et la logique d'enregistrement.

const WEEK_FIRST_HOUR = 8;
const WEEK_LAST_HOUR = 18;
const SLOT_MINUTES = 30;
const PROJECT_COLORS = 8;
const DAY_NAMES = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
// Noms refusés par le serveur (voir FORBIDDEN_PROJECT_NAMES dans server.js)
const RESERVED_PROJECTS = new Set(['caveo', 'resens', 'iveco', 'mercedes', 'stellantis']);

const ICONS = {
  plus: '<path d="M8 3v10M3 8h10"/>',
  chevron: '<path d="M6 3.5 10.5 8 6 12.5"/>'
};
const icon = name => `<svg class="wk-ico" viewBox="0 0 16 16" aria-hidden="true">${ICONS[name]}</svg>`;

let weekMonday = weekBounds().monday;
let weekEntries = [];
let weekRange = { first: WEEK_FIRST_HOUR, last: WEEK_LAST_HOUR };
let weekRequest = 0;
let slotDrag = null;        // sélection en cours à la souris dans le calendrier
let moveDrag = null;        // bloc (activité ou créneau en saisie) déplacé / redimensionné à la souris
let suppressClick = false;  // évite d'ouvrir l'activité juste après l'avoir déplacée
let draggedTask = null;     // tâche du menu en cours de glisser-déposer
let myMenu = { projects: [] };
let myMenuOwner = null;
let myHistory = [];
let myHistoryOwner = null;

const $id = id => document.getElementById(id);
const textKey = v => String(v || '').trim().toLowerCase();
const sameText = (a, b) => textKey(a) === textKey(b);
const uniqueText = list => {
  const seen = new Set();
  return list.filter(v => textKey(v) && !seen.has(textKey(v)) && seen.add(textKey(v)));
};
const hoursText = h => `${Number(h.toFixed(2)).toLocaleString('fr-FR')} h`;
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

function addDays(iso, n) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + n);
  return d.toLocaleDateString('en-CA');
}
function toMinutes(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}
function toHHMM(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

// ───────── Menu personnel : stockage local, par utilisateur ─────────
async function ensureMenu() {
  if (!user || myMenuOwner === user.nom) return;
  const owner = user.nom;
  const settings = await window.api.getSettings();
  if (user?.nom !== owner || myMenuOwner === owner) return;
  const saved = settings.menus?.[owner];
  myMenu = { projects: Array.isArray(saved?.projects) ? saved.projects : [] };
  myMenuOwner = owner;
  // Rien de l'utilisateur précédent ne doit rester à l'écran
  myHistory = [];
  myHistoryOwner = null;
  weekEntries = [];
  weekMonday = weekBounds().monday;
  renderWeek();
  renderMenu();
}

async function storeMenu(menu) {
  const settings = await window.api.getSettings();
  await window.api.saveSettings({ menus: { ...(settings.menus || {}), [user.nom]: menu } });
  myMenu = menu;
}

// Première couleur que ces projets n'utilisent pas encore
function nextColor(projects) {
  const used = new Set(projects.map(p => p.color));
  const free = Array.from({ length: PROJECT_COLORS }, (_, i) => i).find(i => !used.has(i));
  return free ?? projects.length % PROJECT_COLORS;
}

// Après l'enregistrement d'une activité : son projet et sa tâche rejoignent le menu, prêts à resservir
async function rememberActivity({ projet, client, tache }) {
  if (!projet || !tache || isAbsenceTask(tache)) return;
  try {
    await ensureMenu();
    const project = menuProject(projet);
    if (project?.tasks.some(t => sameText(t, tache))) return;
    await storeMenu({
      ...myMenu,
      projects: project
        ? myMenu.projects.map(p => (p === project ? { ...p, tasks: [...p.tasks, tache] } : p))
        : [...myMenu.projects, { nom: projet, client, color: nextColor(myMenu.projects), tasks: [tache] }]
    });
    renderWeek(); // les blocs du projet prennent sa couleur
    renderMenu();
  } catch (err) {
    console.warn('Activité non ajoutée au menu :', err); // l'activité, elle, est bien enregistrée
  }
}

// Historique récent : sert à proposer projets, tâches et client
async function ensureHistory() {
  if (!user || !isConnected || myHistoryOwner === user.nom) return;
  const owner = user.nom;
  try {
    const who = encodeURIComponent(owner);
    const res = await fetch(`${serverUrl}/api/entries?caller=${who}&nom=${who}&du=${addDays(todayISO(), -180)}`);
    if (!res.ok) return;
    const list = await res.json();
    if (user?.nom !== owner) return;
    myHistory = list.filter(e => !isAbsenceTask(e.tache) && !RESERVED_PROJECTS.has(textKey(e.projet)));
    myHistoryOwner = owner;
  } catch (err) {
    console.warn('Historique indisponible :', err);
  }
}

const historyFor = projet => myHistory.filter(e => sameText(e.projet, projet));
const menuProject = projet => myMenu.projects.find(p => sameText(p.nom, projet));
// Client d'un projet : mon menu, sinon ma dernière saisie, sinon le client habituel chez les collègues
const clientFor = projet => menuProject(projet)?.client || historyFor(projet)[0]?.client
  || knownProjectClients.find(p => sameText(p.projet, projet))?.client || '';
const colorClass = projet => {
  const p = menuProject(projet);
  return p ? `pc${p.color % PROJECT_COLORS}` : 'pcx';
};

function closedProjects() {
  try { return new Set(JSON.parse(localStorage.getItem('menuClosed') || '[]')); } catch (_) { return new Set(); }
}

function renderMenu() {
  const box = $id('menuList');
  if (!user) return;
  if (!myMenu.projects.length) {
    box.innerHTML = `<div class="pm-empty"><b>Votre menu est vide</b>
      Choisissez vos projets et leurs tâches. Ils resteront ici, prêts à être glissés dans le calendrier.
      <button type="button" class="btn-primary" data-open-menu>Choisir mes projets</button></div>`;
    return;
  }
  const closed = closedProjects();
  box.innerHTML = myMenu.projects.map((p, i) => {
    const open = !closed.has(p.nom);
    const hours = weekEntries.filter(e => sameText(e.projet, p.nom)).reduce((s, e) => s + Number(e.heures || 0), 0);
    const tasks = p.tasks.length
      ? `<ul class="pm-tasks">${p.tasks.map((t, j) => `<li><button type="button" class="pm-task" draggable="true"
          data-p="${i}" data-t="${j}" title="${escapeHtml(t)}"><span>${escapeHtml(t)}</span>${icon('plus')}</button></li>`).join('')}</ul>`
      : '<div class="pm-tasks pm-none">Aucune tâche choisie</div>';
    return `<div class="pm-project ${colorClass(p.nom)}">
      <button type="button" class="pm-toggle" data-toggle-project="${i}" aria-expanded="${open}" title="${escapeHtml(p.nom)}">
        ${icon('chevron')}<i class="pm-swatch"></i><span class="pm-name">${escapeHtml(p.nom)}</span>
        ${hours ? `<span class="pm-hours">${hoursText(hours)}</span>` : ''}
      </button>${open ? tasks : ''}</div>`;
  }).join('');
}

function taskFromButton(btn) {
  const p = myMenu.projects[btn.dataset.p];
  return { projet: p.nom, client: clientFor(p.nom), tache: p.tasks[btn.dataset.t] };
}

$id('menuList').addEventListener('click', e => {
  if (e.target.closest('[data-open-menu]')) {
    openMenuBuilder();
    return;
  }
  const toggle = e.target.closest('[data-toggle-project]');
  if (toggle) {
    const index = toggle.dataset.toggleProject;
    const nom = myMenu.projects[index].nom;
    const closed = closedProjects();
    if (!closed.delete(nom)) closed.add(nom);
    localStorage.setItem('menuClosed', JSON.stringify([...closed]));
    renderMenu();
    document.querySelector(`[data-toggle-project="${index}"]`)?.focus();
    return;
  }
  const task = e.target.closest('.pm-task');
  if (!task) return;
  const pick = taskFromButton(task);
  if (isDrawerOpen() && !editingEntryId) {
    fillActivity(pick);        // saisie déjà ouverte : on garde le créneau choisi
  } else {
    openNewEntry({ ...nextFreeSlot(), ...pick });
  }
});

$id('menuList').addEventListener('dragstart', e => {
  const btn = e.target.closest?.('.pm-task');
  if (!btn) return;
  draggedTask = taskFromButton(btn);
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData('text/plain', draggedTask.tache);
});
$id('menuList').addEventListener('dragend', () => {
  draggedTask = null;
  renderPending();
});

// ───────── Calendrier ─────────
async function refreshWeek() {
  if (!user) return;
  await ensureMenu();
  if (!user || !serverUrl || slotDrag || moveDrag || draggedTask) return;
  const request = ++weekRequest;
  const owner = user.nom;
  const who = encodeURIComponent(owner);
  let list = null;
  try {
    const res = await fetch(`${serverUrl}/api/entries?caller=${who}&nom=${who}&du=${weekMonday}&au=${addDays(weekMonday, 6)}`);
    if (!res.ok) throw new Error('API fetch failed');
    list = await res.json();
  } catch (err) {
    console.error(err);
  }
  if (request !== weekRequest || user?.nom !== owner) return;
  $id('weekError').classList.toggle('hidden', !!list);
  if (!list) {
    $id('weekError').textContent = 'Impossible de charger vos activités. Nouvel essai dans une minute.';
    return;
  }
  weekEntries = list;
  updateGreeting(list, weekMonday);
  if (slotDrag || moveDrag || draggedTask) return; // affiché au prochain rafraîchissement
  renderWeek();
  renderMenu();
}

function showWeekOf(dateISO) {
  if (!dateISO) return;
  const monday = weekBounds(dateISO).monday;
  if (monday === weekMonday) {
    renderPending();
    return;
  }
  weekMonday = monday;
  weekEntries = [];
  renderWeek();
  refreshWeek();
}

const entriesOn = day => weekEntries.filter(e => isAbsenceTask(e.tache)
  ? e.date <= day && absenceEndDate(e) >= day
  : e.date === day);
const isTimed = e => !!e.start_time && Number(e.heures) > 0
  && !(isAbsenceTask(e.tache) && absenceEndDate(e) !== e.date);
const entrySpan = e => {
  const start = toMinutes(e.start_time);
  return { start, end: Math.min(1440, start + Math.round(Number(e.heures) * 60)) };
};

// Heures réellement passées : une minute couverte par deux activités ne compte qu'une fois
function workedHours(dayEntries) {
  const work = dayEntries.filter(e => !isAbsenceTask(e.tache));
  const spans = work.filter(isTimed).map(entrySpan).sort((a, b) => a.start - b.start);
  let minutes = 0;
  let curStart = -1;
  let curEnd = -1;
  for (const sp of spans) {
    if (sp.start > curEnd) {
      minutes += curEnd - curStart;
      curStart = sp.start;
      curEnd = sp.end;
    } else {
      curEnd = Math.max(curEnd, sp.end);
    }
  }
  minutes += curEnd - curStart;
  const untimed = work.filter(e => !isTimed(e)).reduce((s, e) => s + (Number(e.heures) || 0), 0);
  return minutes / 60 + untimed;
}

// Répartit les activités qui se chevauchent en colonnes côte à côte
function layoutDay(entries) {
  const items = entries.map(e => ({ e, ...entrySpan(e) })).sort((a, b) => a.start - b.start || b.end - a.end);
  let group = [];
  let groupEnd = -1;
  const closeGroup = () => {
    const lanes = Math.max(0, ...group.map(x => x.lane + 1));
    group.forEach(x => { x.lanes = lanes; });
    group = [];
  };
  for (const it of items) {
    if (it.start >= groupEnd) closeGroup();
    it.lane = 0;
    while (group.some(x => x.lane === it.lane && x.end > it.start)) it.lane++;
    group.push(it);
    groupEnd = Math.max(groupEnd, it.end);
  }
  closeGroup();
  return items;
}

function weekTitle(from, to) {
  const a = new Date(`${from}T12:00:00`);
  const b = new Date(`${to}T12:00:00`);
  const full = { day: 'numeric', month: 'long', year: 'numeric' };
  let left = { day: 'numeric' };
  if (a.getFullYear() !== b.getFullYear()) left = full;
  else if (a.getMonth() !== b.getMonth()) left = { day: 'numeric', month: 'long' };
  return `${a.toLocaleDateString('fr-FR', left)} – ${b.toLocaleDateString('fr-FR', full)}`;
}

function entryTooltip(e) {
  if (isAbsenceTask(e.tache)) return `Absence du ${entryStartDateTime(e)} au ${entryFinishDateTime(e)}`;
  const people = entryCollaboratorNames(e);
  return [
    e.tache, e.essai, `${e.projet} · ${e.client}`,
    isTimed(e) ? `${e.start_time} – ${toHHMM(entrySpan(e).end)}` : '',
    e.statut, people.length ? `Avec ${people.join(', ')}` : '', e.desc
  ].filter(Boolean).join('\n');
}

function renderWeek() {
  closeEntryMenu();
  const grid = $id('weekGrid');
  const all = Array.from({ length: 7 }, (_, i) => addDays(weekMonday, i));
  // Le week-end n'apparaît que s'il contient une activité
  const weekend = all.slice(5).some(d => entriesOn(d).some(e => !isAbsenceTask(e.tache) || isTimed(e)));
  const days = weekend ? all : all.slice(0, 5);

  const spans = weekEntries.filter(isTimed).map(entrySpan);
  const first = Math.min(WEEK_FIRST_HOUR, ...spans.map(s => Math.floor(s.start / 60)));
  const last = Math.max(WEEK_LAST_HOUR, ...spans.map(s => Math.ceil(s.end / 60)));
  weekRange = { first, last };
  const hours = last - first;
  const pct = min => ((min - first * 60) / (hours * 60)) * 100;
  const today = todayISO();

  let worked = 0;
  let target = 0;
  const heads = days.map(day => {
    const d = new Date(`${day}T12:00:00`);
    const done = workedHours(entriesOn(day));
    const goal = expectedHoursPerPerson(day, day);
    const ratio = goal ? Math.min(100, (done / goal) * 100) : (done ? 100 : 0);
    worked += done;
    target += goal;
    const label = goal ? `${hoursText(done)} saisies sur ${hoursText(goal)} prévues` : `${hoursText(done)} saisies`;
    return `<div class="wk-day ${day === today ? 'today' : ''}" title="${label}">
      <div class="wk-day-top"><span class="wk-num">${d.getDate()}</span><span class="wk-name">${DAY_NAMES[d.getDay()]}</span>
      ${done ? `<span class="wk-day-h">${hoursText(done)}</span>` : ''}</div>
      <div class="wk-progress ${ratio >= 100 ? 'full' : ''}"><i style="width:${ratio}%"></i></div></div>`;
  }).join('');

  // Absences à la journée et activités sans heure de début
  const untimed = days.map(day => entriesOn(day).filter(e => !isTimed(e)));
  const chip = e => `<button type="button" class="wk-chip ${isAbsenceTask(e.tache) ? 'pcx absence' : colorClass(e.projet)}"
    data-entry="${escapeHtml(e.id)}" title="${escapeHtml(entryTooltip(e))}">${escapeHtml(e.tache)}${Number(e.heures) > 0 ? ` · ${hoursText(Number(e.heures))}` : ''}</button>`;
  const allDay = untimed.some(l => l.length)
    ? `<div class="wk-row wk-all"><span>Journée</span>${untimed.map(l => `<div>${l.map(chip).join('')}</div>`).join('')}</div>`
    : '';

  const block = ({ e, start, end, lane, lanes }) => {
    const length = end - start;
    const size = length < 45 ? 'sm' : length <= 60 ? 'md' : 'lg';
    const absence = isAbsenceTask(e.tache);
    const flag = ['Bloqué', 'En attente'].includes(e.statut) ? `<span class="wk-flag">${escapeHtml(e.statut)}</span> · ` : '';
    const detail = absence ? '' : `<small>${flag}${escapeHtml(e.projet)}${e.client ? ` · ${escapeHtml(e.client)}` : ''}</small>`;
    return `<button type="button" class="wk-ev ${size} ${absence ? 'pcx' : `${colorClass(e.projet)} movable`}" data-entry="${escapeHtml(e.id)}"
      title="${escapeHtml(entryTooltip(e))}"
      style="top:${pct(start)}%;height:${pct(end) - pct(start)}%;left:calc(${(lane / lanes) * 100}% + 2px);width:calc(${100 / lanes}% - 4px)">
      <b>${escapeHtml(e.tache)}</b>${detail}<small class="wk-time">${toHHMM(start)} – ${toHHMM(end)}</small>${absence ? '' : '<span class="wk-resize" aria-hidden="true"></span>'}</button>`;
  };
  const cols = days.map(day =>
    `<div class="wk-col" data-day="${day}">${layoutDay(entriesOn(day).filter(isTimed)).map(block).join('')}</div>`).join('');

  const hourList = Array.from({ length: hours }, (_, i) => first + i);
  const scroll = grid.scrollTop;
  grid.style.setProperty('--days', days.length);
  grid.style.setProperty('--hours', hours);
  grid.innerHTML = `<div class="wk-sticky"><div class="wk-row"><div></div>${heads}</div>${allDay}</div>
    <div class="wk-body"><div class="wk-lines">${hourList.map(() => '<i></i>').join('')}</div>
    <div class="wk-row"><div class="wk-gutter">${hourList.map(h => `<span>${toHHMM(h * 60)}</span>`).join('')}</div>${cols}</div></div>`;
  grid.scrollTop = scroll;

  $id('weekTitle').textContent = weekTitle(days[0], days[days.length - 1]);
  $id('weekTotal').innerHTML = `<b>${hoursText(worked)}</b> sur ${hoursText(target)}`;
  renderNowLine();
  renderPending();
}

function renderNowLine() {
  document.querySelectorAll('.wk-now').forEach(n => n.remove());
  const col = document.querySelector(`.wk-col[data-day="${todayISO()}"]`);
  const now = new Date();
  const min = now.getHours() * 60 + now.getMinutes() - weekRange.first * 60;
  const span = (weekRange.last - weekRange.first) * 60;
  if (!col || min < 0 || min > span) return;
  col.insertAdjacentHTML('beforeend', `<div class="wk-now" style="top:${(min / span) * 100}%"></div>`);
}
setInterval(renderNowLine, 30000);

// Bloc pointillé : créneau en cours de sélection ou de saisie
function drawGhost(day, start, end, label = '', movable = false) {
  document.querySelectorAll('.wk-ghost').forEach(n => n.remove());
  const col = document.querySelector(`.wk-col[data-day="${day}"]`);
  const base = weekRange.first * 60;
  const span = weekRange.last * 60 - base;
  const top = Math.max(start, base);
  const bottom = Math.min(end, base + span);
  if (!col || bottom <= top) return;
  const ghost = document.createElement('div');
  ghost.className = 'wk-ghost';
  ghost.style.top = `${((top - base) / span) * 100}%`;
  ghost.style.height = `${((bottom - top) / span) * 100}%`;
  ghost.textContent = label || `${toHHMM(start)} – ${toHHMM(Math.min(end, 1440))}`;
  if (movable) {
    ghost.classList.add('movable');
    ghost.insertAdjacentHTML('beforeend', '<span class="wk-resize" aria-hidden="true"></span>');
  }
  col.appendChild(ghost);
}

function renderPending() {
  if (slotDrag || moveDrag) return;
  document.querySelectorAll('.wk-ghost').forEach(n => n.remove());
  document.querySelectorAll('.wk-grid [data-entry]').forEach(n =>
    n.classList.toggle('editing', isDrawerOpen() && n.dataset.entry === String(editingEntryId)));
  if (!isDrawerOpen() || editingEntryId) return;
  const start = $id('fStartTime').value;
  if (!start || !(plannedDurationHours > 0)) return;
  const day = isAbsenceTask($id('fTache').value) ? $id('fAbsenceDu').value : $id('fDate').value;
  drawGhost(day, toMinutes(start), toMinutes(start) + plannedDurationHours * 60, '', !isAbsenceTask($id('fTache').value));
}

function slotAt(col, clientY) {
  const box = col.getBoundingClientRect();
  const base = weekRange.first * 60;
  const span = weekRange.last * 60 - base;
  const raw = base + ((clientY - box.top) / box.height) * span;
  const slot = Math.floor(raw / SLOT_MINUTES) * SLOT_MINUTES;
  return Math.max(base, Math.min(base + span - SLOT_MINUTES, slot));
}

// ───────── Glisser un bloc : déplacer (corps) ou changer la durée (bord bas) ─────────
const MOVE_SNAP = 15;     // le début se cale sur le quart d'heure
const RESIZE_SNAP = 30;   // la durée reste en demi-heures, comme dans le formulaire
const DRAG_THRESHOLD = 4; // px avant de considérer qu'il s'agit d'un glisser et pas d'un clic

function minutesAt(col, clientY) {
  const box = col.getBoundingClientRect();
  const base = weekRange.first * 60;
  const span = weekRange.last * 60 - base;
  return base + ((clientY - box.top) / box.height) * span;
}
const colAt = (x, y) => document.elementsFromPoint(x, y).find(el => el.classList?.contains('wk-col'));
const snap = (min, step) => Math.round(min / step) * step;

function startMoveDrag(e) {
  const block = e.target.closest('.wk-ev.movable, .wk-ghost.movable');
  const col = block?.closest('.wk-col');
  if (!block || !col) return false;
  let item;
  if (block.classList.contains('wk-ghost')) {
    const start = toMinutes($id('fStartTime').value);
    item = { kind: 'ghost', start, duration: Math.round(plannedDurationHours * 60), label: '' };
  } else {
    const entry = weekEntries.find(x => String(x.id) === block.dataset.entry);
    if (!entry || !isTimed(entry) || isAbsenceTask(entry.tache)) return false;
    const { start, end } = entrySpan(entry);
    item = { kind: 'entry', entry, start, duration: end - start, label: entry.tache };
  }
  moveDrag = {
    ...item,
    block,
    mode: e.target.closest('.wk-resize') ? 'resize' : 'move',
    day: col.dataset.day,
    grab: minutesAt(col, e.clientY) - item.start, // où le bloc a été saisi
    x: e.clientX, y: e.clientY,
    moved: false,
    to: { day: col.dataset.day, start: item.start, duration: item.duration },
    pointerId: e.pointerId
  };
  // Pas de capture tout de suite : un simple clic doit rester un clic sur le bloc (menu Modifier / Supprimer)
  e.preventDefault();
  return true;
}

function updateMoveDrag(e) {
  const d = moveDrag;
  if (!d.moved) {
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD) return;
    d.moved = true;
    closeEntryMenu();
    try { weekGrid.setPointerCapture(d.pointerId); } catch {}
    d.block.classList.add('wk-dragging');
    document.body.classList.add(d.mode === 'resize' ? 'wk-resizing' : 'wk-moving');
  }
  const base = weekRange.first * 60;
  const top = weekRange.last * 60;
  if (d.mode === 'resize') {
    const col = document.querySelector(`.wk-col[data-day="${d.day}"]`);
    const end = Math.min(1440, snap(minutesAt(col, e.clientY), RESIZE_SNAP));
    const duration = Math.max(RESIZE_SNAP, snap(end - d.start, RESIZE_SNAP));
    d.to = { day: d.day, start: d.start, duration: Math.min(duration, 1440 - d.start) };
  } else {
    const col = colAt(e.clientX, e.clientY) || document.querySelector(`.wk-col[data-day="${d.to.day}"]`);
    const raw = snap(minutesAt(col, e.clientY) - d.grab, MOVE_SNAP);
    const start = Math.max(Math.min(base, d.start), Math.min(raw, Math.max(top, d.start + d.duration) - d.duration));
    d.to = { day: col.dataset.day, start: Math.max(0, Math.min(start, 1440 - d.duration)), duration: d.duration };
  }
  const { day, start, duration } = d.to;
  const times = `${toHHMM(start)} – ${toHHMM(start + duration)}`;
  drawGhost(day, start, start + duration, d.label ? `${times} · ${d.label}` : times);
}

async function finishMoveDrag() {
  const d = moveDrag;
  moveDrag = null;
  document.body.classList.remove('wk-moving', 'wk-resizing');
  d.block.classList.remove('wk-dragging');
  if (!d.moved) { renderPending(); return; }
  suppressClick = true;
  setTimeout(() => { suppressClick = false; }, 0);

  const { day, start, duration } = d.to;
  const changed = day !== d.day || start !== d.start || duration !== d.duration;
  if (d.kind === 'ghost') {
    if (changed) setSlot({ date: day, start: toHHMM(start), duration: duration / 60 });
    renderPending();
    return;
  }
  if (!changed) { renderWeek(); return; }
  await moveEntry(d.entry, day, start, duration);
}

// Enregistre tout de suite le nouvel horaire d'une activité existante
async function moveEntry(entry, day, start, duration) {
  const update = {
    date: day,
    start_time: toHHMM(start),
    end_time: toHHMM(Math.min(start + duration, 1439)),
    heures: duration / 60
  };
  const previous = { ...entry };
  Object.assign(entry, update); // affichage immédiat
  renderWeek();
  try {
    const res = await fetch(`${serverUrl}/api/entries/${encodeURIComponent(entry.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...previous, ...update, nom: user.nom })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Déplacement impossible.');
    const people = entryCollaboratorNames(previous);
    showToast(`Activité déplacée : ${formatDate(day)} ${update.start_time} – ${toHHMM(start + duration)}`
      + (people.length ? ` (aussi pour ${people.join(', ')})` : ''));
    if (editingEntryId === entry.id) setSlot({ date: day, start: update.start_time, duration: duration / 60 });
  } catch (err) {
    Object.assign(entry, previous);
    renderWeek();
    showToast(err.message || 'Déplacement impossible.');
  }
  refreshWeek();
}

const weekGrid = $id('weekGrid');
weekGrid.addEventListener('pointerdown', e => {
  if (e.button !== 0 || slotDrag || moveDrag) return;
  if (startMoveDrag(e)) return;
  const col = e.target.closest('.wk-col');
  if (!col || e.target.closest('[data-entry], .wk-ghost.movable')) return;
  const slot = slotAt(col, e.clientY);
  slotDrag = { col, day: col.dataset.day, from: slot, to: slot, moved: false };
  col.setPointerCapture(e.pointerId);
  drawGhost(slotDrag.day, slot, slot + 60);
});
weekGrid.addEventListener('pointermove', e => {
  if (moveDrag) { updateMoveDrag(e); return; }
  if (!slotDrag) return;
  const slot = slotAt(slotDrag.col, e.clientY);
  if (slot === slotDrag.to) return;
  slotDrag.to = slot;
  slotDrag.moved = true;
  drawGhost(slotDrag.day, Math.min(slotDrag.from, slot), Math.max(slotDrag.from, slot) + SLOT_MINUTES);
});
// Bouton relâché hors du calendrier avant le début du glisser : on abandonne proprement
window.addEventListener('pointerup', () => {
  if (moveDrag && !moveDrag.moved) moveDrag = null;
});
weekGrid.addEventListener('pointerup', () => {
  if (moveDrag) { finishMoveDrag(); return; }
  if (!slotDrag) return;
  const { day, from, to, moved } = slotDrag;
  slotDrag = null;
  const minutes = moved ? Math.abs(to - from) + SLOT_MINUTES : 60; // simple clic = 1 h
  const slot = { date: day, start: toHHMM(Math.min(from, to)), duration: minutes / 60 };
  if (isDrawerOpen() && !editingEntryId && !isAbsenceTask($id('fTache').value)) {
    setSlot(slot);             // déplace le créneau sans perdre la saisie en cours
    renderPending();
  } else {
    openNewEntry(slot);
  }
});
weekGrid.addEventListener('pointercancel', () => {
  if (moveDrag) {
    document.body.classList.remove('wk-moving', 'wk-resizing');
    moveDrag.block.classList.remove('wk-dragging');
    moveDrag = null;
    renderWeek();
    return;
  }
  slotDrag = null;
  renderPending();
});

weekGrid.addEventListener('click', e => {
  if (suppressClick) { suppressClick = false; return; }
  const btn = e.target.closest('[data-entry]');
  const entry = btn && weekEntries.find(x => String(x.id) === btn.dataset.entry);
  if (entry) openEntryMenu(btn, entry);
});

// ───────── Menu d'une activité : Modifier / Supprimer ─────────
let entryMenu = null;

function closeEntryMenu() {
  entryMenu?.remove();
  entryMenu = null;
}

function openEntryMenu(anchor, entry) {
  const same = entryMenu?.dataset.entry === String(entry.id);
  closeEntryMenu();
  if (same) return; // 2e clic sur le même bloc : referme le menu

  const menu = document.createElement('div');
  menu.className = 'wk-menu';
  menu.dataset.entry = String(entry.id);
  menu.setAttribute('role', 'menu');
  const when = isTimed(entry)
    ? `${formatDate(entry.date)} · ${entry.start_time} – ${toHHMM(entrySpan(entry).end)}`
    : formatDate(entry.date);
  menu.innerHTML = `
    <div class="wk-menu-head"><b>${escapeHtml(entry.tache)}</b><small>${escapeHtml(when)}</small></div>
    <button type="button" class="wk-menu-btn" data-action="edit" role="menuitem">Modifier</button>
    <button type="button" class="wk-menu-btn danger" data-action="delete" role="menuitem">Supprimer</button>`;
  document.body.appendChild(menu);

  // Placé à droite du bloc, sinon à gauche, en restant dans la fenêtre
  const r = anchor.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  let left = r.right + 6;
  if (left + m.width > window.innerWidth - 8) left = Math.max(8, r.left - m.width - 6);
  const top = Math.min(Math.max(8, r.top), window.innerHeight - m.height - 8);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  menu.addEventListener('click', ev => {
    const action = ev.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    closeEntryMenu();
    if (action === 'edit') startEditEntry(entry);
    if (action === 'delete') deleteEntry(entry.id);
  });
  entryMenu = menu;
  menu.querySelector('[data-action="edit"]').focus();
}

document.addEventListener('pointerdown', e => {
  if (entryMenu && !e.target.closest('.wk-menu, [data-entry]')) closeEntryMenu();
}, true);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && entryMenu) { closeEntryMenu(); e.preventDefault(); }
}, true); // avant le raccourci Échap qui ferme le panneau de saisie
weekGrid.addEventListener('scroll', closeEntryMenu);
window.addEventListener('resize', closeEntryMenu);

weekGrid.addEventListener('dragover', e => {
  const col = e.target.closest('.wk-col');
  if (!draggedTask || !col) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  const start = slotAt(col, e.clientY);
  drawGhost(col.dataset.day, start, start + 60, `${toHHMM(start)} · ${draggedTask.tache}`);
});
weekGrid.addEventListener('drop', e => {
  const col = e.target.closest('.wk-col');
  if (!draggedTask || !col) return;
  e.preventDefault();
  const pick = draggedTask;
  draggedTask = null;
  openNewEntry({ date: col.dataset.day, start: toHHMM(slotAt(col, e.clientY)), duration: 1, ...pick });
});

$id('weekPrev').addEventListener('click', () => showWeekOf(addDays(weekMonday, -7)));
$id('weekNext').addEventListener('click', () => showWeekOf(addDays(weekMonday, 7)));
$id('weekToday').addEventListener('click', () => showWeekOf(todayISO()));
$id('newEntryBtn').addEventListener('click', () => openNewEntry(nextFreeSlot()));
$id('absenceBtn').addEventListener('click', () =>
  openNewEntry({ ...nextFreeSlot(), duration: 0, tache: ABSENCE_TASK }));

// Premier créneau après la dernière activité du jour (aujourd'hui si visible, sinon lundi)
function nextFreeSlot() {
  const today = todayISO();
  const date = weekBounds(today).monday === weekMonday ? today : weekMonday;
  const ends = entriesOn(date).filter(isTimed).map(e => entrySpan(e).end);
  const start = Math.min(23 * 60, Math.max(WEEK_FIRST_HOUR * 60, ...ends));
  return { date, start: toHHMM(start), duration: 1 };
}

// ───────── Panneau de saisie ─────────
let autoClient = ''; // client rempli automatiquement : remplaçable, contrairement à une saisie manuelle
const isDrawerOpen = () => !$id('entryDrawer').classList.contains('hidden');

function setSlot({ date, start, duration }) {
  $id('fDate').value = date;
  resetEndTime(duration, start);
}

function fillActivity({ tache = '', projet = '', client = '' }) {
  autoClient = client;
  $id('fTache').value = tache;
  $id('fProjet').value = projet;
  $id('fClient').value = client;
  syncEssaiLabVisibility();
  syncAbsenceVisibility();
  syncAbsenceVisibility(); // 2e passage : les dates par défaut viennent d'être posées
  const next = isAbsenceTask(tache) ? null
    : ['fTache', 'fEssai', 'fProjet', 'fClient'].map($id).find(el => !el.value.trim() && el.offsetParent);
  (next || $id('saveBtn')).focus();
  renderPending();
}

function openNewEntry({ date, start, duration, ...activity }) {
  resetEntryForm();
  setSlot({ date, start, duration });
  openEntryDrawer();
  fillActivity(activity);
}

// Avec une activité : mode modification, appelé par startEditEntry() dans renderer.js
function openEntryDrawer(entry = null) {
  ensureHistory(); // mes anciennes tâches, pour les suggestions
  autoClient = '';
  $id('saveMsg').className = 'msg';
  $id('drawerExtra').classList.toggle('hidden', !entry);
  $id('drawerFinishBtn').classList.toggle('hidden', !entry || isAbsenceTask(entry.tache) || !entryHasEnded(entry));
  $id('entryDrawer').classList.remove('hidden');
  $id('entryDrawer').querySelector('.ed-body').scrollTop = 0;
  const visible = entry && entry.date <= addDays(weekMonday, 6) && absenceEndDate(entry) >= weekMonday;
  if (entry && !visible) showWeekOf(entry.date);
  renderPending();
}

function closeEntryDrawer() {
  $id('entryDrawer').classList.add('hidden');
  renderPending();
}

$id('drawerCloseBtn').addEventListener('click', () => resetEntryForm());
$id('drawerDeleteBtn').addEventListener('click', () => { if (editingEntryId) deleteEntry(editingEntryId); });
$id('drawerFinishBtn').addEventListener('click', () => {
  const entry = weekEntries.find(e => e.id === editingEntryId);
  if (entry) finishEntry(entry);
});
['click', 'input', 'change'].forEach(type =>
  $id('entryDrawer').addEventListener(type, () => requestAnimationFrame(renderPending)));
$id('fDate').addEventListener('change', e => showWeekOf(e.target.value));
// Le client suit le projet, sans jamais écraser un client saisi à la main
function syncClientWithProject() {
  const field = $id('fClient');
  if (field.value.trim() && !sameText(field.value, autoClient)) return;
  autoClient = clientFor($id('fProjet').value);
  field.value = autoClient;
}
['input', 'change'].forEach(type => $id('fProjet').addEventListener(type, syncClientWithProject));
$id('fClient').addEventListener('input', () => { autoClient = ''; });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !e.defaultPrevented && isDrawerOpen() && !$id('menuDialog').open
    && !$id('tab-saisie').classList.contains('hidden')) resetEntryForm();
});

let toastTimer = null;
function showToast(text) {
  const el = $id('toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4000);
}

// ───────── Listes de suggestions (saisie libre possible) ─────────
function setupCombo(input, list, getOptions) {
  let active = -1;
  const close = () => {
    list.classList.remove('show');
    active = -1;
  };
  const show = () => {
    const options = uniqueText(getOptions());
    const query = textKey(input.value);
    // Une valeur déjà choisie n'est pas un filtre : on montre toute la liste pour pouvoir en changer
    const found = options.some(o => sameText(o, query)) ? options : options.filter(o => textKey(o).includes(query));
    active = -1;
    list.innerHTML = found.map(o =>
      `<div class="custom-dropdown-item ${sameText(o, query) ? 'selected' : ''}" data-value="${escapeHtml(o)}">${escapeHtml(o)}</div>`).join('');
    list.classList.toggle('show', found.length > 0);
  };
  const choose = item => {
    input.value = item.dataset.value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    close();
  };
  input.addEventListener('click', show);
  input.addEventListener('input', show);
  input.addEventListener('blur', close);
  input.addEventListener('keydown', e => {
    const open = list.classList.contains('show');
    const items = [...list.children];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        show();
        return;
      }
      active = e.key === 'ArrowDown' ? (active + 1) % items.length : (active <= 0 ? items.length : active) - 1;
      items.forEach((it, i) => it.classList.toggle('active', i === active));
      items[active].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && open && items[active]) {
      e.preventDefault();
      choose(items[active]);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      close();
    }
  });
  list.addEventListener('mousedown', e => {
    e.preventDefault(); // garde le focus dans le champ
    const item = e.target.closest('[data-value]');
    if (item) choose(item);
  });
}

const usableProjects = () => uniqueText([...myMenu.projects.map(p => p.nom), ...knownProjects])
  .filter(p => !RESERVED_PROJECTS.has(textKey(p)) && !isAbsenceTask(p));
// Tâches du projet choisi d'abord, puis les miennes sur les autres projets, puis celles du poste
const usableTasks = () => {
  const projet = $id('fProjet').value;
  return [
    ...(menuProject(projet)?.tasks || []),
    ...historyFor(projet).map(e => e.tache),
    ...myMenu.projects.flatMap(p => p.tasks),
    ...myHistory.map(e => e.tache),
    ...tasksForRole(user?.poste)
  ];
};
setupCombo($id('fTache'), $id('fTacheList'), usableTasks);
setupCombo($id('fProjet'), $id('fProjetList'), usableProjects);
const usableClients = () => knownClients.filter(c => !isAbsenceTask(c));
setupCombo($id('fClient'), $id('fClientList'), usableClients);
setupCombo($id('fEssai'), $id('fEssaiList'), labEssaisForCurrentUser);

// ───────── Composer mon menu ─────────
let draft = [];
let draftCurrent = null;
const draftProject = nom => draft.find(p => sameText(p.nom, nom));
const recentProjects = () => uniqueText(myHistory.map(e => e.projet)).filter(p => !draftProject(p)).slice(0, 6);

async function openMenuBuilder() {
  if (!user) return;
  await Promise.all([ensureMenu(), ensureHistory()]);
  if ($id('menuDialog').open) return;
  draft = myMenu.projects.map(p => ({ ...p, tasks: [...p.tasks] }));
  draftCurrent = draft[0]?.nom || null;
  $id('menuProjectSearch').value = '';
  renderBuilderProjects();
  renderBuilderDetail();
  $id('menuDialog').showModal();
  $id('menuProjectSearch').focus();
}

// Un projet ajouté arrive prérempli avec le client et les tâches de l'historique
function addDraftProject(nom) {
  if (draftProject(nom)) return;
  const past = historyFor(nom);
  draft.push({
    nom,
    client: past[0]?.client || '',
    color: nextColor(draft),
    tasks: uniqueText(past.map(e => e.tache)).slice(0, 8)
  });
}

function renderBuilderProjects() {
  const query = $id('menuProjectSearch').value.trim();
  const names = uniqueText([...draft.map(p => p.nom), ...usableProjects()]).filter(n => textKey(n).includes(textKey(query)));
  const box = $id('menuProjects');
  const scroll = box.scrollTop;
  let html = names.map(n => {
    const p = draftProject(n);
    return `<div class="md-row ${sameText(n, draftCurrent) ? 'current' : ''}" data-project="${escapeHtml(n)}">
      <input type="checkbox" ${p ? 'checked' : ''} aria-label="${escapeHtml(n)}">
      <button type="button" title="${escapeHtml(n)}">${escapeHtml(n)}</button>
      ${p ? `<em>${plural(p.tasks.length, 'tâche')}</em>` : ''}</div>`;
  }).join('');
  if (RESERVED_PROJECTS.has(textKey(query))) {
    html += '<p class="pm-none">Ce nom est réservé et ne peut pas être utilisé comme projet.</p>';
  } else if (query && !names.some(n => sameText(n, query))) {
    html += `<button type="button" class="md-add" data-create>Ajouter le projet « ${escapeHtml(query)} »</button>`;
  }
  box.innerHTML = html || '<p class="pm-none">Aucun projet pour le moment. Tapez un nom ci-dessus pour en ajouter un.</p>';
  box.scrollTop = scroll;

  const recent = recentProjects().length;
  $id('menuRecent').classList.toggle('hidden', !recent);
  $id('menuRecent').textContent = recent > 1 ? `Ajouter mes ${recent} projets récents` : 'Ajouter mon projet récent';
  $id('menuCount').textContent = draft.length
    ? `${plural(draft.length, 'projet')}, ${plural(draft.reduce((s, p) => s + p.tasks.length, 0), 'tâche')}`
    : 'Aucun projet choisi';
}

function renderBuilderDetail() {
  const p = draftProject(draftCurrent);
  $id('menuDetailBlank').classList.toggle('hidden', !!p);
  $id('menuDetail').classList.toggle('hidden', !p);
  if (!p) return;
  $id('menuDetailTitle').textContent = p.nom;
  $id('menuClient').value = p.client;
  $id('menuTaskSearch').value = '';
  renderBuilderTasks();
  $id('menuTasks').scrollTop = 0;
}

function renderBuilderTasks() {
  const p = draftProject(draftCurrent);
  if (!p) return;
  const query = $id('menuTaskSearch').value.trim();
  const past = uniqueText([...p.tasks, ...historyFor(p.nom).map(e => e.tache)]);
  const others = tasksForRole(user.poste).filter(t => !isAbsenceTask(t) && !past.some(x => sameText(x, t)));
  const section = (title, list) => {
    const found = list.filter(t => textKey(t).includes(textKey(query)));
    return found.length ? `<div class="md-sec">${title}</div>${found.map(t => `<label class="md-row">
      <input type="checkbox" value="${escapeHtml(t)}" ${p.tasks.some(x => sameText(x, t)) ? 'checked' : ''}><span>${escapeHtml(t)}</span></label>`).join('')}` : '';
  };
  const isNew = query && !isAbsenceTask(query) && ![...past, ...others].some(t => sameText(t, query));
  const box = $id('menuTasks');
  const scroll = box.scrollTop;
  box.innerHTML = (isNew ? `<button type="button" class="md-add" data-create>Ajouter la tâche « ${escapeHtml(query)} »</button>` : '')
    + section('Sur ce projet', past) + section('Tâches de mon poste', others);
  box.scrollTop = scroll;
}

$id('menuProjects').addEventListener('click', e => {
  if (e.target.closest('[data-create]')) {
    const nom = $id('menuProjectSearch').value.trim();
    addDraftProject(nom);
    draftCurrent = nom;
    $id('menuProjectSearch').value = '';
  } else {
    const nom = e.target.closest('[data-project]')?.dataset.project;
    if (!nom) return;
    if (e.target.matches('input') && !e.target.checked) {
      draft = draft.filter(p => !sameText(p.nom, nom));
      if (sameText(draftCurrent, nom)) draftCurrent = null;
    } else {
      addDraftProject(nom);
      draftCurrent = nom;
    }
  }
  renderBuilderProjects();
  renderBuilderDetail();
});
$id('menuProjectSearch').addEventListener('input', renderBuilderProjects);
$id('menuRecent').addEventListener('click', () => {
  recentProjects().forEach(addDraftProject);
  draftCurrent = draftCurrent || draft[0]?.nom;
  renderBuilderProjects();
  renderBuilderDetail();
});
$id('menuTaskSearch').addEventListener('input', renderBuilderTasks);
$id('menuTasks').addEventListener('change', e => {
  const p = draftProject(draftCurrent);
  if (!p) return;
  if (e.target.checked) p.tasks.push(e.target.value);
  else p.tasks = p.tasks.filter(t => !sameText(t, e.target.value));
  renderBuilderProjects();
});
$id('menuTasks').addEventListener('click', e => {
  if (!e.target.closest('[data-create]')) return;
  draftProject(draftCurrent).tasks.push($id('menuTaskSearch').value.trim());
  $id('menuTaskSearch').value = '';
  renderBuilderTasks();
  renderBuilderProjects();
  $id('menuTaskSearch').focus();
});
setupCombo($id('menuClient'), $id('menuClientList'), usableClients);
$id('menuClient').addEventListener('input', e => {
  const p = draftProject(draftCurrent);
  if (p) p.client = e.target.value.trim();
});
$id('menuEditBtn').addEventListener('click', openMenuBuilder);
$id('menuCancel').addEventListener('click', () => $id('menuDialog').close());
$id('menuClose').addEventListener('click', () => $id('menuDialog').close());
$id('menuSave').addEventListener('click', async () => {
  await storeMenu({ projects: draft });
  $id('menuDialog').close();
  renderWeek();
  renderMenu();
  showToast('Menu enregistré.');
});
