// Onglet Admin : qui travaille sur chaque projet (liste à gauche, détail à droite).
// Chargé après renderer.js et week.js, dont il réutilise l'état et les fonctions.

const BOARD_MAX_DAYS = 31; // au-delà, le graphique passe d'un jour à une semaine par barre

let boardEntries = [];     // activités (hors absences) de la période et de l'équipe affichées
let boardSelected = null;  // clé du projet affiché à droite ; null = le premier de la liste
let boardPerson = null;    // personne mise en avant dans le graphique

const boardPeriod = () => ({ du: $id('adminChartDu').value, au: $id('adminChartAu').value });
const initials = nom => String(nom).trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const avatar = nom => `<i class="pv-avatar" aria-hidden="true">${escapeHtml(initials(nom))}</i>`;

function boardProjects() {
  const groups = new Map();
  boardEntries.forEach(e => {
    const key = textKey(e.projet);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  });
  const today = todayISO();
  return [...groups].map(([key, list]) => {
    const byName = new Map();
    list.forEach(e => {
      if (!byName.has(e.nom)) byName.set(e.nom, []);
      byName.get(e.nom).push(e);
    });
    const people = [...byName].map(([nom, entries]) => ({
      nom,
      poste: entries[0].poste || '',
      hours: realHours(entries),
      today: entries.some(e => e.date === today),
      tasks: uniqueText(entries.map(e => e.tache)),
      entries
    })).sort((a, b) => b.hours - a.hours || a.nom.localeCompare(b.nom));
    return {
      key,
      nom: key ? String(list[0].projet).trim() : 'Sans projet',
      clients: uniqueText(list.map(e => e.client)),
      people,
      // Partenaires d'une activité partagée dont les heures ne sont pas visibles ici (autre équipe)
      guests: uniqueText(list.flatMap(e => (e.collaborators || []).map(c => c.nom))).filter(n => !byName.has(n)),
      hours: people.reduce((s, p) => s + p.hours, 0)
    };
  }).sort((a, b) => !a.key - !b.key || b.hours - a.hours || a.nom.localeCompare(b.nom));
}

// Barres du graphique : les jours ouvrés (et les week-ends travaillés), ou les semaines
function boardSlots() {
  const { du, au } = boardPeriod();
  const dates = boardEntries.map(e => e.date).sort();
  const from = du || dates[0];
  const to = au || dates[dates.length - 1];
  if (!from || !to || from > to) return [];
  const byWeek = addDays(from, BOARD_MAX_DAYS) <= to;
  const worked = new Set(dates);
  const slots = [];
  for (let d = byWeek ? weekBounds(from).monday : from; d <= to; d = addDays(d, byWeek ? 7 : 1)) {
    const day = new Date(`${d}T12:00:00`).getDay();
    if (!byWeek && (day === 0 || day === 6) && !worked.has(d)) continue;
    slots.push({ from: d, to: byWeek ? addDays(d, 6) : d, day: DAY_NAMES[day], num: Number(d.slice(8)) });
  }
  return slots;
}

function chartHtml(project) {
  const slots = boardSlots();
  const today = todayISO();
  const picked = project.people.find(p => p.nom === boardPerson);
  const hoursIn = (people, s) => people.reduce((sum, p) =>
    sum + realHours(p.entries.filter(e => e.date >= s.from && e.date <= s.to)), 0);
  const bars = slots.map(s => ({ ...s, all: hoursIn(project.people, s), one: picked ? hoursIn([picked], s) : 0 }));
  const max = Math.max(...bars.map(b => b.all), 1);
  const roomy = bars.length <= 7;
  const byWeek = slots.some(s => s.from !== s.to);
  return `<div class="pv-chart${roomy ? ' roomy' : ''}${picked ? ' picked' : ''}">${bars.map((b, i) => {
    const when = byWeek ? `Semaine du ${formatDate(b.from)}` : `${b.day} ${formatDate(b.from)}`;
    const shown = picked ? b.one : b.all;
    // Sur une longue période, une date sur cinq suffit
    const label = roomy && !byWeek ? `${b.day.slice(0, 3)}. ${b.num}` : (i % 5 === 0 ? formatDate(b.from).slice(0, 5) : '');
    return `<div class="pv-day${today >= b.from && today <= b.to ? ' now' : ''}" title="${when} : ${adminFmtH(shown)}">
      <span class="pv-val">${roomy && shown ? adminFmtH(shown) : ''}</span>
      <span class="pv-col"><i style="height:${b.all / max * 100}%"></i>${picked ? `<b style="height:${b.one / max * 100}%"></b>` : ''}</span>
      <span class="pv-date">${label}</span></div>`;
  }).join('')}</div>`;
}

function detailHtml(p) {
  const today = p.people.filter(x => x.today).length;
  const max = Math.max(...p.people.map(x => x.hours), 0);
  return `<header class="pv-head">
      <div><h3>${escapeHtml(p.nom)}</h3><p>${escapeHtml(p.clients.join(', ') || 'Sans client')}</p></div>
      <dl>
        <div><dd>${adminFmtH(p.hours)}</dd><dt>saisies</dt></div>
        <div><dd>${p.people.length}</dd><dt>${p.people.length > 1 ? 'personnes' : 'personne'}</dt></div>
        <div><dd>${today}</dd><dt>aujourd’hui</dt></div>
      </dl>
    </header>
    <div class="pv-body">
      ${chartHtml(p)}
      <ul class="pv-people">${p.people.map(x => `<li><button type="button" class="pv-person" data-person="${escapeHtml(x.nom)}" aria-pressed="${x.nom === boardPerson}" title="Voir ses jours dans le graphique">
        ${avatar(x.nom)}
        <span class="pv-who">${escapeHtml(x.nom)}${x.nom === user.nom ? ' (vous)' : ''}${x.today ? '<em>Aujourd’hui</em>' : ''}<small>${escapeHtml(x.poste)}</small></span>
        <span class="pv-tasks">${escapeHtml(x.tasks.join(', '))}</span>
        <span class="pv-hours">${adminFmtH(x.hours)}<span class="pv-meter"><i style="width:${max ? x.hours / max * 100 : 0}%"></i></span></span>
      </button></li>`).join('')}</ul>
      ${p.guests.length ? `<p class="pv-guests">Ont aussi participé, sans heures visibles ici : ${escapeHtml(p.guests.join(', '))}</p>` : ''}
    </div>`;
}

function rowHtml(p, current) {
  const more = p.people.length - 3;
  return `<li><button type="button" class="pv-row" data-project-key="${escapeHtml(p.key)}" aria-current="${current}">
    <span class="pv-name">${escapeHtml(p.nom)}<small>${escapeHtml(p.clients.join(', ') || 'Sans client')}</small></span>
    <span class="pv-side"><b>${adminFmtH(p.hours)}</b><span class="pv-stack" title="${escapeHtml(p.people.map(x => x.nom).join(', '))}">${
      p.people.slice(0, 3).map(x => avatar(x.nom)).join('')}${more > 0 ? `<i class="pv-avatar more">+${more}</i>` : ''}</span></span>
  </button></li>`;
}

// Le cadre occupe la hauteur restante de la fenêtre, sans faire défiler la page
function fitBoard() {
  const box = document.querySelector('#tab-admin .pv');
  if (box.offsetParent) box.style.setProperty('--pv-top', `${Math.round(box.getBoundingClientRect().top + window.scrollY)}px`);
}
window.addEventListener('resize', fitBoard);

function renderProjectBoard() {
  if (!user) return;
  fitBoard();
  const list = $id('boardList');
  const detail = $id('boardDetail');
  const query = textKey($id('boardSearch').value);
  const all = boardProjects();
  const kept = all.filter(p => !query || [p.nom, ...p.clients, ...p.guests, ...p.people.flatMap(x => [x.nom, ...x.tasks])]
    .some(v => textKey(v).includes(query)));
  if (!kept.length) {
    list.innerHTML = `<li class="pv-none">${all.length ? 'Aucun résultat. Essayez un autre mot.' : 'Aucun projet'}</li>`;
    detail.innerHTML = all.length ? '' : '<p class="pv-blank">Personne n’a saisi d’activité sur cette période.<br>Choisissez d’autres dates ci-dessus.</p>';
    return;
  }
  const current = kept.find(p => p.key === boardSelected) || kept[0];
  const scroll = list.scrollTop;
  list.innerHTML = kept.map(p => rowHtml(p, p === current)).join('');
  list.scrollTop = scroll;
  detail.innerHTML = detailHtml(current);
}

$id('boardList').addEventListener('click', e => {
  const row = e.target.closest('[data-project-key]');
  if (!row) return;
  boardSelected = row.dataset.projectKey;
  boardPerson = null;
  renderProjectBoard();
  $id('boardDetail').scrollTop = 0;
  document.querySelector('.pv-row[aria-current="true"]')?.focus();
});
$id('boardDetail').addEventListener('click', e => {
  const nom = e.target.closest('[data-person]')?.dataset.person;
  if (!nom) return;
  boardPerson = boardPerson === nom ? null : nom; // recliquer montre à nouveau tout le monde
  renderProjectBoard();
  [...document.querySelectorAll('.pv-person')].find(b => b.dataset.person === nom)?.focus();
});
$id('boardSearch').addEventListener('input', renderProjectBoard);

// Une seule vue à la fois : Projets, Heures ou Saisies du jour
function showAdminView(view) {
  document.querySelectorAll('#adminViews [data-admin-view]').forEach(b => {
    b.classList.toggle('on', b.dataset.adminView === view);
    b.setAttribute('aria-pressed', b.dataset.adminView === view);
  });
  document.querySelectorAll('[data-view-panel]').forEach(p => p.classList.toggle('hidden', p.dataset.viewPanel !== view));
  // La vue du jour a sa propre date : la période ne s'y applique pas
  $id('adminPeriod').classList.toggle('hidden', view === 'day');
  fitBoard();
}
$id('adminViews').addEventListener('click', e => {
  const view = e.target.closest('[data-admin-view]')?.dataset.adminView;
  if (view) showAdminView(view);
});

// Appelé par refreshAdminCharts() avec les activités qu'il vient de charger
function refreshProjectBoard(entries) {
  const { du, au } = boardPeriod();
  boardEntries = entries.filter(e => e.nom && !isAbsenceTask(e.tache) && (!du || e.date >= du) && (!au || e.date <= au));
  renderProjectBoard();
}

function projectBoardFailed() {
  boardEntries = [];
  $id('boardList').innerHTML = '';
  $id('boardDetail').innerHTML = '<p class="pv-blank">Les projets n’ont pas pu être chargés.<br>Cliquez sur ⟳ pour réessayer.</p>';
}

// Changement de compte : rien de l'utilisateur précédent ne reste à l'écran
function resetProjectBoard() {
  boardEntries = [];
  boardSelected = null;
  boardPerson = null;
  $id('boardSearch').value = '';
  $id('adminChartTeamSelector').value = 'all';
  $id('boardList').innerHTML = $id('boardDetail').innerHTML = '';
  showAdminView('projects');
}
