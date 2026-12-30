// Suivi des équipes : tableau de bord de consultation du Super Admin.
// Chargé après renderer.js (user, serverUrl, escapeHtml, formatDate, todayISO, weekBounds,
// expectedDailyHours, isAbsenceTask, absenceEndDate…). N'utilise que des routes existantes du serveur.

const SV_TEAMS = [
  { id: 'industrial', label: 'Industriel, Process et Énergie' },
  { id: 'laboratory', label: 'Laboratoire' },
  { id: 'rd', label: 'R&D' },
  { id: 'project', label: 'Projet / Design / Costing' }
];
const SV_OTHER_TEAM = { id: 'other', label: 'Autres' };
// Statuts : couleur + icône + libellé, jamais la couleur seule
const SV_STATUS = {
  good: { label: 'À jour', icon: '✓' },
  warn: { label: 'Incomplet', icon: '!' },
  bad: { label: 'En retard', icon: '✕' },
  none: { label: 'Rien à saisir', icon: '–' }
};

const sv = {
  period: 'week',          // week | month | custom (unité de la période)
  preset: 'week',          // bouton surligné : week | lastweek | month | custom | null
  anchor: todayISO(),      // date de référence de la période affichée
  du: '', au: '',
  team: 'all',
  sort: 'late',            // late | name
  search: '',
  split: 'projet',        // répartition : projet | client
  data: null,              // { people, days, entries }
  loading: false,
  request: 0,
  detail: null             // nom du collaborateur ouvert dans le panneau
};

const svEl = id => document.getElementById(id);
const svH = n => `${Number((Number(n) || 0).toFixed(1)).toLocaleString('fr-FR')} h`;
const svPct = n => `${Math.round(n)} %`;
const svAddDays = (iso, n) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + n);
  return d.toLocaleDateString('en-CA');
};
const svDow = iso => new Date(`${iso}T12:00:00`).getDay();
const SV_DAY_SHORT = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];

function svStatus(pct, expected) {
  if (!(expected > 0)) return 'none';
  if (pct >= 100) return 'good';
  if (pct >= 80) return 'warn';
  return 'bad';
}

function svChip(status) {
  const s = SV_STATUS[status];
  return `<span class="sv-chip sv-${status}"><i aria-hidden="true">${s.icon}</i>${s.label}</span>`;
}

// ── Période ────────────────────────────────────────────────────────────────
function svRange() {
  if (sv.period === 'custom') return { du: sv.du, au: sv.au };
  if (sv.period === 'month') {
    const d = new Date(`${sv.anchor}T12:00:00`);
    const first = new Date(d.getFullYear(), d.getMonth(), 1, 12);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0, 12);
    return { du: first.toLocaleDateString('en-CA'), au: last.toLocaleDateString('en-CA') };
  }
  const monday = weekBounds(sv.anchor).monday;
  return { du: monday, au: svAddDays(monday, 4) }; // lundi → vendredi
}

function svRangeLabel({ du, au }) {
  if (!du || !au) return '';
  const a = new Date(`${du}T12:00:00`);
  const b = new Date(`${au}T12:00:00`);
  if (sv.period === 'month') return a.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  const full = { day: 'numeric', month: 'long', year: 'numeric' };
  const left = a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear() ? { day: 'numeric' } : { day: 'numeric', month: 'long' };
  return `${a.toLocaleDateString('fr-FR', left)} – ${b.toLocaleDateString('fr-FR', full)}`;
}

function svShift(step) {
  if (sv.period === 'month') {
    const d = new Date(`${sv.anchor}T12:00:00`);
    d.setMonth(d.getMonth() + step, 1);
    sv.anchor = d.toLocaleDateString('en-CA');
  } else {
    sv.period = 'week';
    sv.anchor = svAddDays(sv.anchor, 7 * step);
  }
  const thisWeek = weekBounds(todayISO()).monday;
  const shown = weekBounds(sv.anchor).monday;
  sv.preset = sv.period === 'month'
    ? (sv.anchor.slice(0, 7) === todayISO().slice(0, 7) ? 'month' : null)
    : shown === thisWeek ? 'week' : shown === svAddDays(thisWeek, -7) ? 'lastweek' : null;
  svLoad();
}

// ── Données ────────────────────────────────────────────────────────────────
async function svFetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function svLoad() {
  if (!user?.is_super_admin || !serverUrl) return;
  const { du, au } = svRange();
  if (!du || !au || du > au) return;
  const request = ++sv.request;
  sv.loading = true;
  svRenderShell();
  const caller = encodeURIComponent(user.nom);
  try {
    // Équipe de chaque collaborateur : une requête par équipe (route existante)
    const [teamLists, allUsers, entries] = await Promise.all([
      Promise.all(SV_TEAMS.map(t => svFetchJson(`${serverUrl}/api/team/users?caller=${caller}&team=${t.id}`)
        .then(d => ({ team: t, users: d.users || [] })))),
      svFetchJson(`${serverUrl}/api/team/users?caller=${caller}&team=all`).then(d => d.users || []),
      svFetchJson(`${serverUrl}/api/entries?caller=${caller}&du=${du}&au=${au}`)
    ]);
    if (request !== sv.request) return;

    const teamOf = new Map();
    teamLists.forEach(({ team, users }) => users.forEach(u => { if (!teamOf.has(u.nom)) teamOf.set(u.nom, team); }));
    const people = allUsers
      .filter(u => u.active && u.nom !== user.nom)
      .map(u => ({ nom: u.nom, poste: u.poste, team: teamOf.get(u.nom) || SV_OTHER_TEAM }));

    sv.data = svCompute(people, entries, du, au);
  } catch (err) {
    console.error('Suivi des équipes : chargement impossible', err);
    if (request === sv.request) sv.data = { error: true };
  } finally {
    if (request === sv.request) {
      sv.loading = false;
      svRender();
    }
  }
}

// Heures saisies / prévues par personne et par jour (prévu = jours ouvrés passés, hors absences)
function svCompute(people, entries, du, au) {
  const today = todayISO();
  const byName = new Map(people.map(p => [p.nom, {
    ...p, days: {}, worked: 0, expected: 0, entries: [], absentDays: 0
  }]));

  // Colonnes : jours ouvrés + week-ends où quelqu'un a saisi
  const weekendWithWork = new Set(entries
    .filter(e => !isAbsenceTask(e.tache) && [0, 6].includes(svDow(e.date)))
    .map(e => e.date));
  const days = [];
  for (let d = du; d <= au; d = svAddDays(d, 1)) {
    const dow = svDow(d);
    if ((dow !== 0 && dow !== 6) || weekendWithWork.has(d)) days.push(d);
  }

  byName.forEach(p => days.forEach(day => {
    const dow = svDow(day);
    const goal = dow === 0 || dow === 6 ? 0 : expectedDailyHours(new Date(`${day}T12:00:00`).getMonth());
    p.days[day] = { worked: 0, goal, absent: false, partialAbsence: 0, future: day > today, items: [] };
  }));

  entries.forEach(e => {
    const p = byName.get(e.nom);
    if (!p) return;
    if (isAbsenceTask(e.tache)) {
      const end = absenceEndDate(e);
      const timed = !!e.start_time && Number(e.heures) > 0 && end === e.date;
      days.forEach(day => {
        if (day < e.date || day > end) return;
        const cell = p.days[day];
        if (timed) cell.partialAbsence += Number(e.heures);
        else cell.absent = true;
      });
      p.entries.push(e);
      return;
    }
    const cell = p.days[e.date];
    if (!cell) return;
    const h = Number(e.heures) || 0;
    cell.worked += h;
    cell.items.push(e);
    p.entries.push(e);
  });

  byName.forEach(p => {
    Object.values(p.days).forEach(c => {
      if (c.absent) { c.goal = 0; p.absentDays += 1; }
      else c.goal = Math.max(0, c.goal - c.partialAbsence);
      p.worked += c.worked;
      if (!c.future) p.expected += c.goal; // on ne peut pas être en retard sur demain
    });
    p.pct = p.expected > 0 ? (p.worked / p.expected) * 100 : 0;
    p.status = svStatus(p.pct, p.expected);
    const t = p.days[today];
    p.emptyToday = !!t && !t.absent && t.goal > 0 && t.worked === 0;
  });

  return { people: [...byName.values()], days, entries, du, au };
}

// ── Rendu ──────────────────────────────────────────────────────────────────
function svVisiblePeople() {
  const q = sv.search.trim().toLowerCase();
  return (sv.data?.people || [])
    .filter(p => sv.team === 'all' || p.team.id === sv.team)
    .filter(p => !q || p.nom.toLowerCase().includes(q) || String(p.poste).toLowerCase().includes(q));
}

function svRenderShell() {
  const root = svEl('suiviRoot');
  if (!root) return;
  if (!root.dataset.ready) {
    root.dataset.ready = '1';
    root.innerHTML = `
      <div class="sv-toolbar">
        <div class="sv-seg" role="group" aria-label="Période">
          <button type="button" data-period="week">Cette semaine</button>
          <button type="button" data-period="lastweek">Semaine dernière</button>
          <button type="button" data-period="month">Ce mois</button>
          <button type="button" data-period="custom">Personnalisé</button>
        </div>
        <div class="sv-nav">
          <button type="button" class="sv-icon" data-shift="-1" aria-label="Période précédente">‹</button>
          <span class="sv-range" id="svRange"></span>
          <button type="button" class="sv-icon" data-shift="1" aria-label="Période suivante">›</button>
        </div>
        <div class="sv-custom hidden" id="svCustom">
          <input type="date" id="svDu" aria-label="Du"> <span>→</span> <input type="date" id="svAu" aria-label="Au">
        </div>
        <div class="sv-spacer"></div>
        <select id="svTeam" aria-label="Équipe">
          <option value="all">Toutes les équipes</option>
          ${SV_TEAMS.map(t => `<option value="${t.id}">${escapeHtml(t.label)}</option>`).join('')}
          <option value="other">Autres</option>
        </select>
        <input type="search" id="svSearch" placeholder="Rechercher…" aria-label="Rechercher une personne">
        <button type="button" class="sv-icon" id="svRefresh" aria-label="Actualiser" title="Actualiser">⟳</button>
        <div class="sv-actions">
          <button type="button" class="sv-btn" id="svActionsBtn" aria-haspopup="menu" aria-expanded="false">Actions ▾</button>
          <div class="sv-menu hidden" id="svActionsMenu" role="menu">
            <button type="button" role="menuitem" data-action="alert">🔔 Envoyer une alerte (sans saisie)</button>
            <button type="button" role="menuitem" data-action="morning">☀️ Envoyer le rappel du matin</button>
            <button type="button" role="menuitem" data-action="backup">💾 Sauvegarder la base</button>
          </div>
        </div>
      </div>
      <div class="sv-summary" id="svSummary"></div>
      <section class="sv-card">
        <div class="sv-card-head">
          <h2>Heures saisies par jour</h2>
          <div class="sv-legend" aria-hidden="true">
            <span><i class="sv-l1"></i>&lt; 50 %</span><span><i class="sv-l2"></i>&lt; 80 %</span>
            <span><i class="sv-l3"></i>&lt; 100 %</span><span><i class="sv-l4"></i>objectif atteint</span>
            <span><i class="sv-labs"></i>absent</span>
          </div>
        </div>
        <div class="sv-grid-wrap" id="svGrid"></div>
      </section>
      <section class="sv-card">
        <div class="sv-card-head">
          <h2>Où va le temps</h2>
          <div class="sv-seg sm" role="group" aria-label="Répartition">
            <button type="button" data-split="projet">Par projet</button>
            <button type="button" data-split="client">Par client</button>
          </div>
        </div>
        <div id="svSplit"></div>
      </section>
      <aside class="sv-drawer hidden" id="svDrawer" aria-label="Détail du collaborateur"></aside>
      <div class="sv-tip hidden" id="svTip" role="tooltip"></div>`;
    svBind(root);
  }
  root.querySelectorAll('[data-period]').forEach(b => {
    b.classList.toggle('on', b.dataset.period === sv.preset);
    b.setAttribute('aria-pressed', String(b.dataset.period === sv.preset));
  });
  svEl('svCustom').classList.toggle('hidden', sv.period !== 'custom');
  root.querySelectorAll('[data-shift]').forEach(b => { b.disabled = sv.period === 'custom'; });
  root.querySelectorAll('[data-split]').forEach(b => b.classList.toggle('on', b.dataset.split === sv.split));
  svEl('svTeam').value = sv.team;
  const range = svRange();
  svEl('svRange').textContent = svRangeLabel(range);
  if (sv.period === 'custom') { svEl('svDu').value = sv.du; svEl('svAu').value = sv.au; }
  root.classList.toggle('sv-loading', sv.loading);
}

function svRender() {
  svRenderShell();
  const d = sv.data;
  const grid = svEl('svGrid');
  if (!d) return;
  if (d.error) {
    grid.innerHTML = `<div class="sv-empty sv-err">Impossible de charger les données. Vérifiez la connexion au serveur puis cliquez sur ⟳.</div>`;
    ['svSummary', 'svSplit'].forEach(id => { svEl(id).innerHTML = ''; });
    return;
  }
  const people = svVisiblePeople();
  svRenderSummary(people);
  svRenderGrid(people, d.days);
  const names = new Set(people.map(p => p.nom));
  const work = d.entries.filter(e => names.has(e.nom) && !isAbsenceTask(e.tache));
  svRenderBars('svSplit', work, sv.split, sv.split === 'client' ? 'Sans client' : 'Sans projet');
  if (sv.detail) svOpenDetail(sv.detail);
}

// Une seule ligne de synthèse (remplace tuiles + cartes équipes)
function svRenderSummary(people) {
  const worked = people.reduce((s, p) => s + p.worked, 0);
  const expected = people.reduce((s, p) => s + p.expected, 0);
  const pct = expected > 0 ? (worked / expected) * 100 : 0;
  const counted = people.filter(p => p.status !== 'none');
  const good = counted.filter(p => p.status === 'good');
  const late = counted.filter(p => p.status === 'bad');
  const showToday = sv.data.days.includes(todayISO());
  const empty = people.filter(p => p.emptyToday);
  const who = list => escapeHtml(list.map(p => p.nom).join(', '));
  svEl('svSummary').innerHTML = `
    <div class="sv-sum-main">
      <b>${expected > 0 ? svPct(pct) : '—'}</b>
      <div><span>des heures prévues sont saisies</span><small>${svH(worked)} sur ${svH(expected)} à date</small></div>
      <span class="sv-meter" aria-hidden="true"><i style="width:${Math.min(100, pct)}%"></i></span>
    </div>
    <div class="sv-sum-item" title="${who(good)}">${svChip('good')}<b>${good.length}</b><span>/ ${counted.length}</span></div>
    <div class="sv-sum-item" title="${who(late)}">${svChip('bad')}<b>${late.length}</b></div>
    ${showToday ? `<div class="sv-sum-item" title="${who(empty)}"><span class="sv-chip sv-none"><i aria-hidden="true">–</i>Rien saisi aujourd'hui</span><b>${empty.length}</b></div>` : ''}`;
}

function svCellLevel(c) {
  if (c.absent) return 'abs';
  if (c.future && !c.worked) return 'fut';
  if (!c.worked) return c.goal > 0 ? '0' : 'off';
  if (!(c.goal > 0)) return '4';
  const r = c.worked / c.goal;
  return r >= 1 ? '4' : r >= 0.8 ? '3' : r >= 0.5 ? '2' : '1';
}

function svRenderGrid(people, days) {
  const grid = svEl('svGrid');
  if (!people.length) {
    grid.innerHTML = `<div class="sv-empty">Aucun collaborateur pour ces filtres.</div>`;
    return;
  }
  const sorter = sv.sort === 'name'
    ? (a, b) => a.nom.localeCompare(b.nom)
    : (a, b) => (a.status === 'none') - (b.status === 'none') || a.pct - b.pct || a.nom.localeCompare(b.nom);
  const today = todayISO();
  const groups = [...SV_TEAMS, SV_OTHER_TEAM]
    .map(t => ({ team: t, members: people.filter(p => p.team.id === t.id).sort(sorter) }))
    .filter(g => g.members.length);

  const head = days.map(d => {
    const dt = new Date(`${d}T12:00:00`);
    return `<th class="sv-day ${d === today ? 'today' : ''}" scope="col"><span>${SV_DAY_SHORT[dt.getDay()]}</span><b>${dt.getDate()}</b></th>`;
  }).join('');

  const row = p => `<tr data-person="${escapeHtml(p.nom)}" class="${sv.detail === p.nom ? 'on' : ''}">
      <th scope="row" class="sv-who"><b>${escapeHtml(p.nom)}</b><small>${escapeHtml(p.poste || '')}</small></th>
      ${days.map(d => {
        const c = p.days[d];
        const lvl = svCellLevel(c);
        const txt = c.absent ? 'Abs' : c.worked ? Number(c.worked.toFixed(1)).toLocaleString('fr-FR') : (lvl === '0' ? '0' : '');
        return `<td class="sv-c sv-l${lvl} ${d === today ? 'today' : ''}" data-day="${d}">${txt}</td>`;
      }).join('')}
      <td class="sv-tot">
        <div class="sv-tot-top"><b>${svH(p.worked)}</b><span>/ ${svH(p.expected)}</span></div>
        <div class="sv-meter sm" aria-hidden="true"><i style="width:${Math.min(100, p.pct)}%"></i></div>
      </td>
      <td class="sv-st">${svChip(p.status)}${p.status !== 'none' ? `<small>${svPct(p.pct)}</small>` : ''}</td>
    </tr>`;

  grid.innerHTML = `<table class="sv-grid" style="min-width:${300 + 250 + days.length * 44}px">
    <colgroup><col style="width:220px">${days.map(() => '<col>').join('')}<col style="width:150px"><col style="width:120px"></colgroup>
    <thead><tr><th scope="col" class="sv-who">Collaborateur</th>${head}<th scope="col" class="sv-tot">Total à date</th><th scope="col" class="sv-st">Statut</th></tr></thead>
    ${groups.map(g => `<tbody>
      <tr class="sv-group"><th colspan="${days.length + 3}" scope="rowgroup">${escapeHtml(g.team.label)} <span>${g.members.length}</span></th></tr>
      ${g.members.map(row).join('')}
    </tbody>`).join('')}
  </table>`;
}

// Barres horizontales à une seule série : une couleur, valeur en bout de barre
function svRenderBars(id, entries, key, emptyLabel) {
  const box = svEl(id);
  const map = new Map();
  entries.forEach(e => {
    const label = String(e[key] ?? '').trim() || emptyLabel;
    map.set(label, (map.get(label) || 0) + (Number(e.heures) || 0));
  });
  let rows = [...map.entries()].filter(([, h]) => h > 0).sort((a, b) => b[1] - a[1]);
  if (!rows.length) {
    box.innerHTML = `<div class="sv-empty">Aucune heure saisie sur la période.</div>`;
    return;
  }
  const TOP = 8;
  if (rows.length > TOP + 1) {
    const rest = rows.slice(TOP);
    rows = [...rows.slice(0, TOP), [`Autres (${rest.length})`, rest.reduce((s, r) => s + r[1], 0)]];
  }
  const total = rows.reduce((s, r) => s + r[1], 0);
  const max = Math.max(...rows.map(r => r[1]));
  box.innerHTML = `<div class="sv-bars">${rows.map(([label, h]) => `
    <div class="sv-bar" title="${escapeHtml(label)} : ${svH(h)} (${svPct((h / total) * 100)})">
      <span class="sv-bar-lab">${escapeHtml(label)}</span>
      <span class="sv-bar-track"><i style="width:${(h / max) * 100}%"></i></span>
      <span class="sv-bar-val">${svH(h)} <small>${svPct((h / total) * 100)}</small></span>
    </div>`).join('')}</div>`;
}

// ── Panneau de détail d'un collaborateur ───────────────────────────────────
function svOpenDetail(nom) {
  const p = sv.data?.people?.find(x => x.nom === nom);
  const drawer = svEl('svDrawer');
  if (!p || !drawer) return svCloseDetail();
  sv.detail = nom;
  document.querySelectorAll('#svGrid tr[data-person]').forEach(r => r.classList.toggle('on', r.dataset.person === nom));

  const work = p.entries.filter(e => !isAbsenceTask(e.tache));
  const absences = p.entries.filter(e => isAbsenceTask(e.tache));
  const sum = key => {
    const m = new Map();
    work.forEach(e => {
      const k = String(e[key] ?? '').trim() || '—';
      m.set(k, (m.get(k) || 0) + (Number(e.heures) || 0));
    });
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  const bars = list => {
    if (!list.length) return `<div class="sv-empty">Rien sur la période.</div>`;
    const max = Math.max(...list.map(r => r[1]));
    return `<div class="sv-bars">${list.slice(0, 8).map(([l, h]) => `
      <div class="sv-bar"><span class="sv-bar-lab" title="${escapeHtml(l)}">${escapeHtml(l)}</span>
      <span class="sv-bar-track"><i style="width:${(h / max) * 100}%"></i></span><span class="sv-bar-val">${svH(h)}</span></div>`).join('')}</div>`;
  };
  const byDay = [...work].sort((a, b) => b.date.localeCompare(a.date) || String(a.start_time).localeCompare(String(b.start_time)));
  const dayGroups = [];
  byDay.forEach(e => {
    let g = dayGroups.find(x => x.date === e.date);
    if (!g) dayGroups.push(g = { date: e.date, items: [] });
    g.items.push(e);
  });

  drawer.innerHTML = `
    <div class="sv-dr-head">
      <div><h3>${escapeHtml(p.nom)}</h3><small>${escapeHtml(p.poste || '')} · ${escapeHtml(p.team.label)}</small></div>
      <button type="button" class="sv-icon" id="svDrawerClose" aria-label="Fermer">✕</button>
    </div>
    <div class="sv-dr-body">
      <div class="sv-dr-stat">
        <div><b>${svH(p.worked)}</b><small>saisies</small></div>
        <div><b>${svH(p.expected)}</b><small>prévues à date</small></div>
        <div><b>${p.expected > 0 ? svPct(p.pct) : '—'}</b><small>${svChip(p.status)}</small></div>
      </div>
      ${absences.length ? `<p class="sv-dr-abs">Absence : ${absences.map(a => a.date === absenceEndDate(a)
        ? formatDate(a.date) : `${formatDate(a.date)} → ${formatDate(absenceEndDate(a))}`).map(escapeHtml).join(', ')}</p>` : ''}
      <h4>Par projet</h4>${bars(sum('projet'))}
      <h4>Par tâche</h4>${bars(sum('tache'))}
      <h4>Activités</h4>
      ${dayGroups.length ? dayGroups.map(g => `
        <div class="sv-dr-day"><div class="sv-dr-date">${escapeHtml(new Date(`${g.date}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }))}
          <span>${svH(g.items.reduce((s, e) => s + (Number(e.heures) || 0), 0))}</span></div>
          ${g.items.map(e => `<div class="sv-dr-item">
            <span class="sv-dr-time">${e.start_time ? escapeHtml(e.start_time) : '—'}</span>
            <span class="sv-dr-what"><b>${escapeHtml(e.tache)}</b><small>${escapeHtml(e.projet || '')}${e.client ? ` · ${escapeHtml(e.client)}` : ''}${e.statut ? ` · ${escapeHtml(e.statut)}` : ''}</small></span>
            <span class="sv-dr-h">${svH(e.heures)}</span></div>`).join('')}
        </div>`).join('') : `<div class="sv-empty">Aucune activité sur la période.</div>`}
    </div>`;
  drawer.classList.remove('hidden');
  svEl('svDrawerClose').addEventListener('click', svCloseDetail);
}

function svCloseDetail() {
  sv.detail = null;
  svEl('svDrawer')?.classList.add('hidden');
  document.querySelectorAll('#svGrid tr.on').forEach(r => r.classList.remove('on'));
}

// ── Infobulle sur une case ─────────────────────────────────────────────────
function svShowTip(cell, ev) {
  const tip = svEl('svTip');
  const p = sv.data?.people?.find(x => x.nom === cell.closest('tr')?.dataset.person);
  const c = p?.days[cell.dataset.day];
  if (!tip || !c) return;
  const date = new Date(`${cell.dataset.day}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  let body;
  if (c.absent) body = '<div>Absent(e) toute la journée</div>';
  else if (!c.worked) body = `<div>${c.future ? 'Jour à venir' : 'Aucune heure saisie'}${c.goal > 0 ? ` · objectif ${svH(c.goal)}` : ''}</div>`;
  else {
    const lines = new Map();
    c.items.forEach(e => {
      const k = `${e.projet || '—'} · ${e.tache}`;
      lines.set(k, (lines.get(k) || 0) + (Number(e.heures) || 0));
    });
    const list = [...lines.entries()].sort((a, b) => b[1] - a[1]);
    body = `<div class="sv-tip-sum">${svH(c.worked)}${c.goal > 0 ? ` sur ${svH(c.goal)}` : ''}</div>`
      + list.slice(0, 5).map(([k, h]) => `<div class="sv-tip-row"><span>${escapeHtml(k)}</span><b>${svH(h)}</b></div>`).join('')
      + (list.length > 5 ? `<div class="sv-tip-more">+ ${list.length - 5} autre(s)</div>` : '');
  }
  if (c.partialAbsence) body += `<div class="sv-tip-more">Absence courte : ${svH(c.partialAbsence)}</div>`;
  tip.innerHTML = `<div class="sv-tip-head"><b>${escapeHtml(p.nom)}</b><span>${escapeHtml(date)}</span></div>${body}`;
  tip.classList.remove('hidden');
  const r = cell.getBoundingClientRect();
  const t = tip.getBoundingClientRect();
  let left = r.left + r.width / 2 - t.width / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - t.width - 8));
  let top = r.top - t.height - 8;
  if (top < 8) top = r.bottom + 8;
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

// ── Événements ─────────────────────────────────────────────────────────────
function svBind(root) {
  root.addEventListener('click', e => {
    const period = e.target.closest('[data-period]')?.dataset.period;
    if (period) {
      sv.preset = period;
      if (period === 'week') { sv.period = 'week'; sv.anchor = todayISO(); }
      if (period === 'lastweek') { sv.period = 'week'; sv.anchor = svAddDays(todayISO(), -7); }
      if (period === 'month') { sv.period = 'month'; sv.anchor = todayISO(); }
      if (period === 'custom') {
        const r = svRange(); // part de la période affichée
        sv.period = 'custom';
        sv.du = sv.du || r.du;
        sv.au = sv.au || r.au;
      }
      svLoad();
      return;
    }
    const split = e.target.closest('[data-split]')?.dataset.split;
    if (split) { sv.split = split; return svRender(); }
    if (e.target.closest('#svActionsBtn')) {
      const menu = svEl('svActionsMenu');
      menu.classList.toggle('hidden');
      svEl('svActionsBtn').setAttribute('aria-expanded', String(!menu.classList.contains('hidden')));
      return;
    }
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (action && e.target.closest('#svActionsMenu')) {
      svEl('svActionsMenu').classList.add('hidden');
      return svRunAction(action);
    }
    const shift = e.target.closest('[data-shift]')?.dataset.shift;
    if (shift) return svShift(Number(shift));
    const row = e.target.closest('tr[data-person]');
    if (row) return sv.detail === row.dataset.person ? svCloseDetail() : svOpenDetail(row.dataset.person);
  });
  svEl('svRefresh').addEventListener('click', svLoad);
  svEl('svTeam').addEventListener('change', e => { sv.team = e.target.value; svRender(); });
  svEl('svSort').addEventListener('change', e => { sv.sort = e.target.value; svRender(); });
  svEl('svSearch').addEventListener('input', e => { sv.search = e.target.value; svRender(); });
  ['svDu', 'svAu'].forEach(id => svEl(id).addEventListener('change', () => {
    sv.du = svEl('svDu').value;
    sv.au = svEl('svAu').value;
    if (sv.du && sv.au && sv.du <= sv.au) svLoad();
  }));
  const grid = svEl('svGrid');
  grid.addEventListener('pointerover', e => {
    const cell = e.target.closest('td.sv-c');
    if (cell) svShowTip(cell, e);
  });
  grid.addEventListener('pointerleave', () => svEl('svTip')?.classList.add('hidden'));
  grid.addEventListener('pointerout', e => { if (!e.relatedTarget?.closest?.('td.sv-c')) svEl('svTip')?.classList.add('hidden'); });
  grid.addEventListener('scroll', () => svEl('svTip')?.classList.add('hidden'));
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && sv.detail) svCloseDetail();
    if (e.key === 'Escape') svEl('svActionsMenu')?.classList.add('hidden');
  });
  document.addEventListener('pointerdown', e => {
    if (!e.target.closest('.sv-actions')) svEl('svActionsMenu')?.classList.add('hidden');
  });
}

// Actions qui étaient dans l'onglet Admin
async function svRunAction(action) {
  const calls = {
    alert: { url: '/api/alerts/test?force=1', body: { force: true }, ok: 'Alerte envoyée aux équipes (collaborateurs sans saisie).' },
    morning: { url: '/api/alerts/morning-test', body: {}, ok: 'Rappel du matin envoyé.' },
    backup: { url: '/api/backup', body: {}, ok: 'Sauvegarde de la base effectuée.' }
  };
  const c = calls[action];
  if (!c || !serverUrl) return;
  try {
    const res = await fetch(`${serverUrl}${c.url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caller: user.nom, ...c.body })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Échec');
    showToast(data.path ? `${c.ok} (${data.path})` : c.ok);
  } catch (err) {
    showToast(err.message || 'Échec de l\'action.');
  }
}

// Appelé à l'ouverture de l'onglet "Suivi des équipes"
function refreshSuivi() {
  if (!user?.is_super_admin) return;
  svRenderShell();
  svLoad();
}
