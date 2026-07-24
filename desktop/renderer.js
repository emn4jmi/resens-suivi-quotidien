// Roles / tasks loaded from server (Excel matrices)
let ROLES = {};
const GENERIC_TASKS = ["Réunion / coordination", "Formation", "Administratif", "Support autre équipe", "Absence"];
const ABSENCE_TASK = "Absence";
const ABSENCE_TASK_ALIASES = ["Absence", "abssens", "Absens", "absences", "Absences"];
const AUTRE_TAG = "__autre__";
let LAB_ESSAI_TASK = "Réalisation d'un essai laboratoire";
let LAB_ESSAI_TASKS = [
  "Réalisation d'un essai laboratoire",
  'Réalisation/Suivi/participation à un essai laboratoire'
];
let LAB_ESSAIS = [];
let LAB_ESSAIS_BY_ROLE = {};

let user = null;
let serverUrl = '';
let isConnected = false;
let checkConnectionInterval = null;
let loginNomListenerBound = false;
let knownCollabs = [];
let rolesLoaded = false;
let editingEntryId = null;
let todayEntriesCache = [];
let lastRecapEntries = [];
let plannedDurationHours = 0;
let activityBaseTime = null;

// Date format helper
function todayISO() {
  return new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD
}

function weekBounds(dateValue = '') {
  const date = dateValue ? new Date(`${dateValue}T12:00:00`) : new Date();
  const day = date.getDay();
  const monday = new Date(date);
  monday.setDate(date.getDate() - (day === 0 ? 6 : day - 1));
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  return {
    monday: monday.toLocaleDateString('en-CA'),
    sunday: sunday.toLocaleDateString('en-CA')
  };
}

function timeValue(date) {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function resetEndTime(duration = 0, startValue = '') {
  activityBaseTime = new Date();
  activityBaseTime.setSeconds(0, 0);
  if (startValue) {
    const [hours, minutes] = startValue.split(':').map(Number);
    activityBaseTime.setHours(hours, minutes, 0, 0);
  }
  plannedDurationHours = Math.max(0, Number(duration || 0));
  const startInput = document.getElementById('fStartTime');
  if (startInput) startInput.value = timeValue(activityBaseTime);
  renderTimePlan();
}

function updateActivityStart(startValue) {
  if (!startValue) return;
  const [hours, minutes] = startValue.split(':').map(Number);
  activityBaseTime = new Date();
  activityBaseTime.setHours(hours, minutes, 0, 0);
  renderTimePlan();
}

function calculatedFinishTime() {
  if (!activityBaseTime) return '';
  return timeValue(new Date(activityBaseTime.getTime() + plannedDurationHours * 3600000));
}

function renderTimePlan() {
  const hoursInput = document.getElementById('fHeures');
  const preview = document.getElementById('timePreview');
  if (!hoursInput || !preview || !activityBaseTime) return;

  plannedDurationHours = Math.round(plannedDurationHours * 2) / 2;
  hoursInput.value = String(plannedDurationHours);
  const wholeHours = Math.floor(plannedDurationHours);
  const minutes = Math.round((plannedDurationHours - wholeHours) * 60);
  preview.textContent = `${wholeHours}h${String(minutes).padStart(2, '0')} · Fin : ${calculatedFinishTime()}`;
}

function adjustPlannedTime(deltaHours) {
  plannedDurationHours = Math.max(0, plannedDurationHours + deltaHours);
  renderTimePlan();
}

function formatDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function absenceEndDate(entry) {
  return entry?.date_fin || entry?.date || '';
}

function isFullDayAbsence(entry) {
  return isAbsenceTask(entry?.tache) && (!entry.start_time || !(Number(entry.heures) > 0));
}

function absenceStatusForRange(du, au) {
  const today = todayISO();
  const fin = au || du;
  if (!du) return 'Planifié';
  if (fin < today) return 'Terminé';
  if (du > today) return 'Planifié';
  return 'En cours';
}

function entryStartDateTime(entry) {
  if (isAbsenceTask(entry?.tache)) {
    if (!isFullDayAbsence(entry) && entry.start_time) {
      return `${formatDate(entry.date)} ${entry.start_time}`;
    }
    return formatDate(entry.date);
  }
  if (!entry.date || !entry.start_time) return '—';
  return `${formatDate(entry.date)} ${entry.start_time}`;
}

function entryFinishDateTime(entry) {
  if (isAbsenceTask(entry?.tache)) {
    if (!isFullDayAbsence(entry) && entry.start_time && Number.isFinite(Number(entry.heures))) {
      const finish = new Date(`${entry.date}T${entry.start_time}:00`);
      finish.setTime(finish.getTime() + Number(entry.heures) * 3600000);
      return `${finish.toLocaleDateString('fr-FR')} ${timeValue(finish)}`;
    }
    return formatDate(absenceEndDate(entry));
  }
  if (!entry.date || !entry.start_time || !Number.isFinite(Number(entry.heures))) {
    return entry.date && entry.end_time ? `${formatDate(entry.date)} ${entry.end_time}` : '—';
  }
  const finish = new Date(`${entry.date}T${entry.start_time}:00`);
  finish.setTime(finish.getTime() + Number(entry.heures) * 3600000);
  return `${finish.toLocaleDateString('fr-FR')} ${timeValue(finish)}`;
}

function absenceDisplayProjet(entry) {
  return isAbsenceTask(entry?.tache) ? '—' : (entry.projet || '—');
}

function absenceDisplayClient(entry) {
  return isAbsenceTask(entry?.tache) ? '—' : (entry.client || '—');
}

function absenceHoursLabel(entry) {
  if (isFullDayAbsence(entry)) return '—';
  return `${Number(entry.heures).toFixed(1)}h`;
}

function displayStatut(entry) {
  if (isAbsenceTask(entry?.tache)) {
    return absenceStatusForRange(entry.date, absenceEndDate(entry));
  }
  return entry.statut || '—';
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function tasksForRole(role) {
  const fromExcel = ROLES[role] || [];
  // Deduplicate while preserving order
  const seen = new Set();
  const list = [];
  for (const t of fromExcel.concat(GENERIC_TASKS)) {
    if (!seen.has(t)) {
      seen.add(t);
      list.push(t);
    }
  }
  return list;
}

async function loadRolesFromServer() {
  if (!serverUrl) return false;
  try {
    const response = await fetch(`${serverUrl}/api/roles`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error('roles fetch failed');
    const data = await response.json();
    ROLES = data.tasksByRole || {};
    LAB_ESSAI_TASK = data.labEssaiTask || LAB_ESSAI_TASK;
    if (Array.isArray(data.labEssaiTasks) && data.labEssaiTasks.length) {
      LAB_ESSAI_TASKS = data.labEssaiTasks;
    }
    LAB_ESSAIS = data.labEssais || [];
    rolesLoaded = true;
    populatePosteSelect(data.roles || Object.keys(ROLES));
    if (user) await refreshLabEssaisForRole(user.poste);
    return true;
  } catch (err) {
    console.error('Error loading roles from server:', err);
    return false;
  }
}

async function refreshLabEssaisForRole(role) {
  if (!serverUrl || !role) {
    LAB_ESSAIS_BY_ROLE[role] = LAB_ESSAIS.slice();
    syncEssaiLabVisibility();
    return;
  }
  try {
    const response = await fetch(
      `${serverUrl}/api/tasks?poste=${encodeURIComponent(role)}`,
      { signal: AbortSignal.timeout(4000) }
    );
    if (response.ok) {
      const data = await response.json();
      LAB_ESSAIS_BY_ROLE[role] = data.labEssais || LAB_ESSAIS.slice();
      if (data.labEssaiTask) LAB_ESSAI_TASK = data.labEssaiTask;
      if (Array.isArray(data.labEssaiTasks) && data.labEssaiTasks.length) {
        LAB_ESSAI_TASKS = data.labEssaiTasks;
      }
    } else {
      LAB_ESSAIS_BY_ROLE[role] = LAB_ESSAIS.slice();
    }
  } catch (err) {
    LAB_ESSAIS_BY_ROLE[role] = LAB_ESSAIS.slice();
  }
  syncEssaiLabVisibility();
}

function labEssaisForCurrentUser() {
  if (!user?.poste) return LAB_ESSAIS.slice();
  return (LAB_ESSAIS_BY_ROLE[user.poste] || LAB_ESSAIS).slice();
}

function isAllowedLabEssai(value) {
  const name = String(value || '').trim();
  return !!name && labEssaisForCurrentUser().includes(name);
}

function enforceLabEssaiSelection() {
  const input = document.getElementById('fEssai');
  if (!input) return;
  const value = input.value.trim();
  if (value && !isAllowedLabEssai(value)) input.value = '';
}

function isAbsenceTask(tache = '') {
  const value = String(tache || '').trim().toLowerCase();
  return ABSENCE_TASK_ALIASES.some(alias => alias.toLowerCase() === value);
}

function datesBetweenInclusive(fromISO, toISO) {
  if (!fromISO || !toISO) return [];
  const dates = [];
  const cur = new Date(`${fromISO}T12:00:00`);
  const end = new Date(`${toISO}T12:00:00`);
  if (Number.isNaN(cur.getTime()) || Number.isNaN(end.getTime()) || cur > end) return [];
  while (cur <= end) {
    dates.push(cur.toLocaleDateString('en-CA'));
    cur.setDate(cur.getDate() + 1);
  }
  return dates;
}

function syncAbsenceVisibility() {
  const detailsWrap = document.getElementById('activityDetailsWrap');
  const collabWrap = document.getElementById('collaborationWrap');
  const singleDateWrap = document.getElementById('singleDateWrap');
  const absenceDatesWrap = document.getElementById('absenceDatesWrap');
  const timeWrap = document.getElementById('activityTimeWrap');
  const timeLabel = timeWrap?.querySelector('label');
  const tache = document.getElementById('fTache')?.value.trim() || '';
  const isAbsence = isAbsenceTask(tache);
  const duVal = document.getElementById('fAbsenceDu')?.value || '';
  const auVal = document.getElementById('fAbsenceAu')?.value || '';
  const sameDay = !!(duVal && auVal && duVal === auVal);
  // Durée seulement pour absence courte (même jour). Période multi-jours = journées entières.
  const showDuration = !isAbsence || sameDay;

  detailsWrap?.classList.toggle('hidden', isAbsence);
  collabWrap?.classList.toggle('hidden', isAbsence);
  singleDateWrap?.classList.toggle('hidden', isAbsence);
  absenceDatesWrap?.classList.toggle('hidden', !isAbsence);
  timeWrap?.classList.toggle('hidden', !showDuration);

  if (timeLabel) {
    timeLabel.textContent = isAbsence
      ? 'Durée (facultatif — absence courte le même jour)'
      : 'Heures de l’activité';
  }

  if (isAbsence) {
    document.getElementById('fProjet').value = '';
    document.getElementById('fClient').value = '';
    populateCollaboratorList([]);
    setCollaboratorDropdownOpen(false);
    const day = document.getElementById('fDate')?.value || todayISO();
    const du = document.getElementById('fAbsenceDu');
    const au = document.getElementById('fAbsenceAu');
    if (du && !du.value) du.value = day;
    if (au && !au.value) au.value = day;
    if (!sameDay) {
      plannedDurationHours = 0;
      renderTimePlan();
    }
  }
}

function syncEssaiLabVisibility(selectedEssai = '') {
  const wrap = document.getElementById('essaiLabWrap');
  const input = document.getElementById('fEssai');
  const list = document.getElementById('essaisList');
  if (!wrap || !input || !list) return;
  const tache = document.getElementById('fTache').value.trim();
  const show = LAB_ESSAI_TASKS.includes(tache) && !isAbsenceTask(tache);
  wrap.classList.toggle('hidden', !show);
  if (!show) {
    input.value = '';
    list.innerHTML = '';
    return;
  }
  const options = labEssaisForCurrentUser();
  list.innerHTML = options.map(essai => `<option value="${escapeHtml(essai)}"></option>`).join('');
  if (selectedEssai && options.includes(selectedEssai)) {
    input.value = selectedEssai;
  } else if (!options.includes(input.value.trim())) {
    input.value = '';
  }
}

function populatePosteSelect(roles) {
  const sel = document.getElementById('loginPoste');
  const current = sel.value;
  sel.innerHTML = '<option value="">-- Sélectionner --</option>';
  (roles || []).forEach(role => {
    const o = document.createElement('option');
    o.value = role;
    o.textContent = role;
    sel.appendChild(o);
  });
  const autre = document.createElement('option');
  autre.value = AUTRE_TAG;
  autre.textContent = 'Autre (à préciser)';
  sel.appendChild(autre);
  if (current && Array.from(sel.options).some(o => o.value === current)) {
    sel.value = current;
  }
}

function statutClass(s) {
  if (s === "En cours") return "encours";
  if (s === "Terminé") return "termine";
  if (s === "Planifié") return "planifie";
  if (s === "Bloqué") return "bloque";
  return "attente";
}

// Connection checker
async function checkConnection() {
  const settings = await window.api.getSettings();
  serverUrl = settings.serverUrl ? settings.serverUrl.replace(/\/$/, '') : '';

  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const retryBtn = document.getElementById('retryConnBtn');
  const banner = document.getElementById('offlineBanner');

  if (!serverUrl) {
    statusDot.className = 'status-dot';
    statusText.textContent = 'Non configuré';
    if (retryBtn) retryBtn.style.display = 'none';
    if (banner) banner.classList.remove('visible');
    isConnected = false;
    return false;
  }

  try {
    const response = await fetch(`${serverUrl}/api/health`, { signal: AbortSignal.timeout(4000) });
    if (response.ok) {
      statusDot.className = 'status-dot connected';
      statusText.textContent = 'En ligne';
      if (retryBtn) retryBtn.style.display = 'none';
      if (banner) banner.classList.remove('visible');
      if (!isConnected) {
        isConnected = true;
        onConnected();
      }
      return true;
    }
  } catch (err) {
    // Offline
  }

  statusDot.className = 'status-dot';
  statusText.textContent = 'Hors ligne';
  if (retryBtn) retryBtn.style.display = 'inline';
  if (banner) banner.classList.add('visible');
  isConnected = false;
  return false;
}

// Actions to perform once connected
async function onConnected() {
  await loadRolesFromServer();
  await loadAutocompleteData();
  if (user) {
    populateTacheSelect(user.poste);
    refreshTodayList();
    refreshRecap();
    refreshCheckinBadge();
  }
}

/** Red badge on taskbar/tray until the logged-in user has at least one entry for today */
async function refreshCheckinBadge() {
  if (!window.api || !window.api.setCheckinPending) return;

  if (!user || !serverUrl || !isConnected) {
    await window.api.setCheckinPending(false);
    return;
  }

  try {
    const today = todayISO();
    const response = await fetch(
      `${serverUrl}/api/check-today?nom=${encodeURIComponent(user.nom)}&date=${today}`
    );
    if (!response.ok) throw new Error('check failed');
    const data = await response.json();
    await window.api.setCheckinPending(!data.hasEntries);
  } catch (err) {
    // Keep previous badge state on transient errors
  }
}

// Autocomplete and selections populator
async function loadAutocompleteData() {
  if (!isConnected || !serverUrl) return;

  try {
    // Load collaborators names for login screen
    const collabResponse = await fetch(`${serverUrl}/api/collaborateurs`);
    if (collabResponse.ok) {
      knownCollabs = await collabResponse.json();
      const nomsDatalist = document.getElementById('nomsList');
      nomsDatalist.innerHTML = knownCollabs.map(c => `<option value="${escapeHtml(c.nom)}">`).join('');

      // Bind role auto-fill once (avoid stacking listeners on each refresh)
      if (!loginNomListenerBound) {
        loginNomListenerBound = true;
        document.getElementById('loginNom').addEventListener('input', (e) => {
          const val = e.target.value.trim().toLowerCase();
          const match = knownCollabs.find(c => c.nom.toLowerCase() === val);
          if (match) {
            const loginPosteSelect = document.getElementById('loginPoste');
            const hasOption = Array.from(loginPosteSelect.options).some(o => o.value === match.poste);
            if (hasOption) {
              loginPosteSelect.value = match.poste;
              document.getElementById('posteAutreWrap').classList.add('hidden');
            } else {
              loginPosteSelect.value = '__autre__';
              document.getElementById('posteAutreWrap').classList.remove('hidden');
              document.getElementById('posteAutre').value = match.poste;
            }
          }
        });
      }

    }

    // Cross-team collaboration is selected while creating an activity.
    if (user) {
      populateCollaboratorList();
    }

    // Load projects list
    const projResponse = await fetch(`${serverUrl}/api/projets`);
    if (projResponse.ok) {
      const projects = await projResponse.json();
      const projetsDatalist = document.getElementById('projetsList');
      projetsDatalist.innerHTML = projects.map(p => `<option value="${escapeHtml(p)}">`).join('');
    }
  } catch (err) {
    console.error('Error fetching autocomplete data:', err);
  }
}

// Populate searchable task suggestions; the input also accepts new values
function populateTacheSelect(role) {
  const list = document.getElementById('tachesList');
  list.innerHTML = tasksForRole(role)
    .map(t => `<option value="${escapeHtml(t)}"></option>`)
    .join('');
}

// Initialize Application UI
async function initApp() {
  // Version badge
  try {
    const ver = await window.api.getAppVersion();
    const el = document.getElementById('appVersion');
    if (el && ver) el.textContent = `v${ver}`;
  } catch (_) { /* ignore */ }

  // Load initial settings
  const settings = await window.api.getSettings();
  serverUrl = settings.serverUrl ? settings.serverUrl.replace(/\/$/, '') : '';
  user = settings.user;

  // Run connection checkers
  await checkConnection();
  checkConnectionInterval = setInterval(checkConnection, 10000);
  setInterval(() => {
    if (user && isConnected) {
      refreshCheckinBadge();
      if (!document.getElementById('tab-saisie').classList.contains('hidden')) {
        refreshTodayList();
      }
    }
  }, 60000);

  if (!serverUrl) {
    window.api.openSettingsDialog();
  }

  // Handle Login Role Option Change
  document.getElementById('loginPoste').addEventListener('change', (e) => {
    document.getElementById('posteAutreWrap').classList.toggle('hidden', e.target.value !== AUTRE_TAG);
  });

  // Login Button Click
  document.getElementById('loginBtn').addEventListener('click', async () => {
    if (!isConnected) {
      showMsg('loginMsg', 'Hors ligne. Veuillez configurer ou vérifier votre connexion au serveur.', 'err');
      return;
    }

    const nom = document.getElementById('loginNom').value.trim();
    let poste = document.getElementById('loginPoste').value;
    const msg = document.getElementById('loginMsg');

    if (!nom || !poste) {
      showMsg('loginMsg', 'Merci de renseigner votre nom et votre poste.', 'err');
      return;
    }

    if (poste === AUTRE_TAG) {
      const custom = document.getElementById('posteAutre').value.trim();
      if (!custom) {
        showMsg('loginMsg', 'Merci de préciser votre poste.', 'err');
        return;
      }
      poste = custom;
    }

    try {
      const response = await fetch(`${serverUrl}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nom, poste })
      });

      if (!response.ok) {
        throw new Error('Server rejected login');
      }

      const resData = await response.json();
      user = resData.user;
      
      // Persist logged user locally
      await window.api.saveSettings({ user });
      startDashboard();
    } catch (err) {
      showMsg('loginMsg', 'Erreur de communication avec le serveur.', 'err');
      console.error(err);
    }
  });

  // If already logged in, skip identification screen
  if (user) {
    startDashboard();
  } else {
    document.getElementById('loginScreen').classList.remove('hidden');
    document.getElementById('appScreen').classList.add('hidden');
    if (isConnected) {
      await loadRolesFromServer();
      await loadAutocompleteData();
    }
  }
}

function resetAdminPanels() {
  const missed = document.getElementById('missedList');
  const teamAdmin = document.getElementById('teamAdminList');
  if (missed) missed.innerHTML = '';
  if (teamAdmin) teamAdmin.innerHTML = '';
}

function showSaisieTab() {
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  const saisieTab = document.querySelector('.tab[data-tab="saisie"]');
  if (saisieTab) saisieTab.classList.add('active');
  document.getElementById('tab-saisie')?.classList.remove('hidden');
  document.getElementById('tab-recap')?.classList.add('hidden');
  document.getElementById('tab-admin')?.classList.add('hidden');
}

// Start Dashboard View
async function startDashboard() {
  document.getElementById('loginScreen').classList.add('hidden');
  document.getElementById('appScreen').classList.remove('hidden');

  // Never keep another user's Admin lists after login / user switch
  resetAdminPanels();
  showSaisieTab();

  // Refresh role-derived admin and team scope from the server.
  await refreshUserFromServer();

  updateHeaderWhoBox();

  document.getElementById('fDate').value = todayISO();
  const currentWeek = weekBounds();
  document.getElementById('filDu').value = currentWeek.monday;
  document.getElementById('filAu').value = currentWeek.sunday;
  resetEndTime();
  if (!rolesLoaded) {
    loadRolesFromServer().then(() => populateTacheSelect(user.poste));
  } else {
    populateTacheSelect(user.poste);
  }
  
  refreshTodayList();
  loadAutocompleteData();
  refreshCheckinBadge();
}

async function refreshUserFromServer() {
  if (!user?.nom || !user?.poste || !serverUrl) return;
  try {
    const response = await fetch(`${serverUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nom: user.nom, poste: user.poste })
    });
    if (!response.ok) return;
    const data = await response.json();
    if (data.user) {
      user = data.user;
      await window.api.saveSettings({ user });
    }
  } catch (err) {
    console.warn('Could not refresh user/admin status:', err);
  }
}

function updateHeaderWhoBox() {
  const whoBox = document.getElementById('whoBox');
  const adminBadge = user.is_admin
    ? ` <span class="badge termine" style="margin-left:6px;">Responsable équipe</span>`
    : '';
  whoBox.innerHTML = `
    <b>${escapeHtml(user.nom)}</b>${adminBadge}<br>
    <span>${escapeHtml(user.poste)}</span>
    <div class="action-links">
      <span class="action-link" id="switchUser">Changer</span>
      <span class="action-link" id="settingsLink">⚙️ Config</span>
    </div>
  `;

  document.getElementById('adminTabBtn').classList.toggle('hidden', !user.is_admin);

  // Bind logout switcher and settings modal launcher
  document.getElementById('switchUser').addEventListener('click', async () => {
    user = null;
    await window.api.saveSettings({ user: null });
    resetAdminPanels();
    showSaisieTab();
    document.getElementById('appScreen').classList.add('hidden');
    document.getElementById('loginScreen').classList.remove('hidden');
    document.getElementById('adminTabBtn').classList.add('hidden');
    document.getElementById('loginNom').value = '';
    document.getElementById('loginPoste').value = '';
    document.getElementById('posteAutreWrap').classList.add('hidden');
    loadAutocompleteData();
  });

  document.getElementById('settingsLink').addEventListener('click', () => {
    window.api.openSettingsDialog();
  });
}

// Helper to show forms alerts
function showMsg(elementId, text, type) {
  const el = document.getElementById(elementId);
  el.className = 'msg ' + type;
  el.textContent = text;
  
  if (type === 'ok') {
    setTimeout(() => { el.className = 'msg hidden'; }, 4000);
  }
}

// Tab management switcher
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    
    const which = tab.dataset.tab;
    document.getElementById('tab-saisie').classList.toggle('hidden', which !== 'saisie');
    document.getElementById('tab-recap').classList.toggle('hidden', which !== 'recap');
    document.getElementById('tab-admin').classList.toggle('hidden', which !== 'admin');
    
    if (which === 'recap') {
      refreshRecap();
    }
    if (which === 'admin') {
      const teamTitle = document.getElementById('teamAdminTitle');
      if (teamTitle) teamTitle.textContent = user.team?.name || 'Mon équipe';
      refreshMissedList();
      refreshTeamAdminList();
    }
  });
});

async function refreshMissedList() {
  const box = document.getElementById('missedList');
  if (!serverUrl || !user?.is_admin) {
    box.innerHTML = `<div class="empty">Accès réservé aux administrateurs.</div>`;
    return;
  }
  try {
    const response = await fetch(
      `${serverUrl}/api/missed-today?caller=${encodeURIComponent(user.nom)}`
    );
    if (!response.ok) throw new Error('fetch failed');
    const data = await response.json();
    const allowedRoles = new Set(user.team?.memberRoles || []);
    const users = (data.users || []).filter(u => allowedRoles.has(u.poste));
    if (!users.length) {
      box.innerHTML = `<div class="empty">Tous les collaborateurs actifs ont saisi une activité aujourd'hui (${formatDate(data.date)}).</div>`;
      return;
    }
    let html = `<table><thead><tr><th>Collaborateur</th><th>Poste</th><th>Dernière saisie</th></tr></thead><tbody>`;
    users.forEach(u => {
      html += `<tr>
        <td>${escapeHtml(u.nom)}</td>
        <td>${escapeHtml(u.poste)}</td>
        <td>${u.last_checkin_date ? formatDate(u.last_checkin_date) : '—'}</td>
      </tr>`;
    });
    html += `</tbody></table>`;
    box.innerHTML = html;
  } catch (err) {
    box.innerHTML = `<div class="empty" style="color:var(--red);">Erreur lors du chargement.</div>`;
  }
}

async function refreshTeamAdminList() {
  const box = document.getElementById('teamAdminList');
  if (!box) return;
  if (!serverUrl || !user?.is_admin) {
    box.innerHTML = `<div class="empty">Accès réservé aux administrateurs.</div>`;
    return;
  }
  try {
    const response = await fetch(
      `${serverUrl}/api/team/users?caller=${encodeURIComponent(user.nom)}`
    );
    if (!response.ok) throw new Error('fetch failed');
    const data = await response.json();
    const list = (data.users || []).filter(u => u.manageable);
    const teamTitle = document.getElementById('teamAdminTitle');
    if (teamTitle) teamTitle.textContent = data.team?.name || 'Mon équipe';
    if (!list.length) {
      box.innerHTML = `<div class="empty">Aucun membre dans cette équipe.</div>`;
      return;
    }
    let html = `<table><thead><tr><th>Collaborateur</th><th>Poste</th><th>Actif</th></tr></thead><tbody>`;
    list.forEach(u => {
      html += `<tr>
        <td>${escapeHtml(u.nom)}</td>
        <td>${escapeHtml(u.poste)}</td>
        <td><label class="toggle-cell"><input type="checkbox" data-toggle="active" data-nom="${escapeHtml(u.nom)}" ${u.active ? 'checked' : ''}> Actif</label></td>
      </tr>`;
    });
    html += `</tbody></table>`;
    box.innerHTML = html;

    box.querySelectorAll('input[data-toggle]').forEach(input => {
      input.addEventListener('change', async () => {
        const nom = input.dataset.nom;
        const row = input.closest('tr');
        const activeBox = row.querySelector('input[data-toggle="active"]');
        try {
          const response = await fetch(`${serverUrl}/api/collaborateurs/${encodeURIComponent(nom)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              caller: user.nom,
              active: activeBox.checked
            })
          });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || 'Échec');
          showMsg('adminMsg', `${nom} mis à jour.`, 'ok');
        } catch (err) {
          showMsg('adminMsg', err.message || 'Erreur de mise à jour.', 'err');
          refreshTeamAdminList();
        }
      });
    });
  } catch (err) {
    box.innerHTML = `<div class="empty" style="color:var(--red);">Erreur lors du chargement de l'équipe.</div>`;
  }
}

document.getElementById('refreshMissedBtn')?.addEventListener('click', () => {
  refreshMissedList();
  refreshTeamAdminList();
});
document.getElementById('testTeamsBtn')?.addEventListener('click', async () => {
  if (!serverUrl || !user?.is_admin) return;
  try {
    const response = await fetch(`${serverUrl}/api/alerts/test?force=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caller: user.nom, force: true })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'échec');
    showMsg('adminMsg', 'Alerte Teams 14h de test envoyée (si le webhook est configuré).', 'ok');
  } catch (err) {
    showMsg('adminMsg', err.message || 'Échec de l\'envoi Teams. Vérifiez ADMIN_ALERT_WEBHOOK_URL.', 'err');
  }
});
document.getElementById('testMorningBtn')?.addEventListener('click', async () => {
  if (!serverUrl || !user?.is_admin) return;
  try {
    const response = await fetch(`${serverUrl}/api/alerts/morning-test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caller: user.nom })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'échec');
    const team = data.team ? ` (${data.team})` : '';
    showMsg('adminMsg', `Rappel Teams 8h30 envoyé à votre équipe${team}.`, 'ok');
  } catch (err) {
    showMsg('adminMsg', err.message || 'Échec du rappel 8h30. Vérifiez le webhook de votre équipe.', 'err');
  }
});
document.getElementById('backupNowBtn')?.addEventListener('click', async () => {
  if (!serverUrl || !user?.is_admin) return;
  try {
    const response = await fetch(`${serverUrl}/api/backup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caller: user.nom })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'échec');
    showMsg('adminMsg', data.path ? `Sauvegarde créée : ${data.path}` : 'Sauvegarde effectuée.', 'ok');
  } catch (err) {
    showMsg('adminMsg', err.message || 'Échec de la sauvegarde.', 'err');
  }
});

document.getElementById('retryConnBtn')?.addEventListener('click', () => checkConnection());
document.getElementById('retryConnBtn2')?.addEventListener('click', () => checkConnection());
document.getElementById('subtract30Btn')?.addEventListener('click', () => adjustPlannedTime(-0.5));
document.getElementById('add30Btn')?.addEventListener('click', () => adjustPlannedTime(0.5));
document.getElementById('add60Btn')?.addEventListener('click', () => adjustPlannedTime(1));
document.getElementById('fStartTime')?.addEventListener('change', (event) => {
  updateActivityStart(event.target.value);
});
document.getElementById('fTache')?.addEventListener('input', () => {
  syncEssaiLabVisibility();
  syncAbsenceVisibility();
});
document.getElementById('fTache')?.addEventListener('change', () => {
  syncEssaiLabVisibility();
  syncAbsenceVisibility();
});
document.getElementById('fAbsenceDu')?.addEventListener('change', syncAbsenceVisibility);
document.getElementById('fAbsenceAu')?.addEventListener('change', syncAbsenceVisibility);
document.getElementById('fEssai')?.addEventListener('change', enforceLabEssaiSelection);
document.getElementById('fEssai')?.addEventListener('blur', enforceLabEssaiSelection);

function getSelectedCollaboratorNames() {
  return [...document.querySelectorAll('#fCollaboratorList input[type="checkbox"]:checked')]
    .map(input => input.value)
    .filter(Boolean);
}

function syncCollaboratorToggleLabel() {
  const toggle = document.getElementById('fCollaboratorToggle');
  if (!toggle) return;
  const names = getSelectedCollaboratorNames();
  if (!names.length) {
    toggle.textContent = 'Aucun collaborateur';
    return;
  }
  if (names.length === 1) {
    toggle.textContent = names[0];
    return;
  }
  if (names.length <= 3) {
    toggle.textContent = names.join(', ');
    return;
  }
  toggle.textContent = `${names.length} collaborateurs sélectionnés`;
}

function syncCollaboratorPostes() {
  const names = getSelectedCollaboratorNames();
  const postes = names
    .map(name => knownCollabs.find(c => c.nom === name)?.poste)
    .filter(Boolean);
  const field = document.getElementById('fCollaboratorPoste');
  if (!field) return;
  field.value = postes.length ? [...new Set(postes)].join(', ') : '';
  field.placeholder = names.length
    ? ''
    : 'Sélectionnez un ou plusieurs collaborateurs';
  syncCollaboratorToggleLabel();
}

function setCollaboratorDropdownOpen(open) {
  const dropdown = document.getElementById('fCollaboratorDropdown');
  if (!dropdown || dropdown.classList.contains('disabled')) return;
  dropdown.classList.toggle('open', open);
  const toggle = document.getElementById('fCollaboratorToggle');
  if (toggle) toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function setCollaboratorListEnabled(enabled) {
  const dropdown = document.getElementById('fCollaboratorDropdown');
  const toggle = document.getElementById('fCollaboratorToggle');
  if (dropdown) dropdown.classList.toggle('disabled', !enabled);
  if (toggle) toggle.disabled = !enabled;
  setCollaboratorDropdownOpen(false);
  document.querySelectorAll('#fCollaboratorList input[type="checkbox"]').forEach(input => {
    input.disabled = !enabled;
  });
}

function populateCollaboratorList(selectedNames = null) {
  const box = document.getElementById('fCollaboratorList');
  if (!box || !user) return;
  const selected = new Set(
    selectedNames == null
      ? getSelectedCollaboratorNames()
      : selectedNames
  );
  const available = knownCollabs.filter(c => c.active && c.nom !== user.nom);
  if (!available.length) {
    box.innerHTML = `<div class="collab-empty">Aucun autre collaborateur disponible.</div>`;
    syncCollaboratorPostes();
    return;
  }
  box.innerHTML = available.map(c => `
    <label class="collab-option">
      <input type="checkbox" value="${escapeHtml(c.nom)}" ${selected.has(c.nom) ? 'checked' : ''}>
      <span>${escapeHtml(c.nom)}</span>
    </label>
  `).join('');
  box.querySelectorAll('input[type="checkbox"]').forEach(input => {
    input.addEventListener('change', syncCollaboratorPostes);
  });
  syncCollaboratorPostes();
}

document.getElementById('fCollaboratorToggle')?.addEventListener('click', (event) => {
  event.preventDefault();
  const dropdown = document.getElementById('fCollaboratorDropdown');
  if (!dropdown || dropdown.classList.contains('disabled')) return;
  setCollaboratorDropdownOpen(!dropdown.classList.contains('open'));
});

document.addEventListener('click', (event) => {
  const dropdown = document.getElementById('fCollaboratorDropdown');
  if (!dropdown || dropdown.classList.contains('disabled')) return;
  if (!dropdown.contains(event.target)) {
    setCollaboratorDropdownOpen(false);
  }
});

// Save Entry Submission (create or update)
document.getElementById('saveBtn').addEventListener('click', async () => {
  if (!isConnected) {
    showMsg('saveMsg', 'Hors ligne. Saisie désactivée temporairement.', 'err');
    return;
  }

  const date = document.getElementById('fDate').value;
  const absenceDu = document.getElementById('fAbsenceDu')?.value || '';
  const absenceAu = document.getElementById('fAbsenceAu')?.value || '';
  const heures = parseFloat(document.getElementById('fHeures').value);
  const startTime = document.getElementById('fStartTime').value;
  const tache = document.getElementById('fTache').value.trim();
  const essai = document.getElementById('fEssai').value.trim();
  const isAbsence = isAbsenceTask(tache);
  const projet = isAbsence ? ABSENCE_TASK : document.getElementById('fProjet').value.trim();
  const client = isAbsence ? ABSENCE_TASK : document.getElementById('fClient').value.trim();
  const desc = document.getElementById('fDesc').value.trim();
  const absenceDates = isAbsence ? datesBetweenInclusive(absenceDu, absenceAu) : [];
  const statut = isAbsence
    ? absenceStatusForRange(absenceDu, absenceAu)
    : document.getElementById('fStatut').value;

  if (isAbsence) {
    if (!absenceDu || !absenceAu || !absenceDates.length) {
      showMsg('saveMsg', 'Merci de renseigner la date début et la date fin (début ≤ fin).', 'err');
      return;
    }
    if (!tache) {
      showMsg('saveMsg', 'Merci de sélectionner la tâche Absence.', 'err');
      return;
    }
  } else if (!date || !startTime || !heures || heures <= 0 || !tache || !projet || !client) {
    showMsg(
      'saveMsg',
      (!heures || heures <= 0)
        ? 'Ajoutez ou retirez du temps avec les boutons avant d’enregistrer.'
        : 'Merci de renseigner : date, heure de début, tâche, projet et client.',
      'err'
    );
    return;
  }
  if (!isAbsence && LAB_ESSAI_TASKS.includes(tache) && !isAllowedLabEssai(essai)) {
    showMsg('saveMsg', 'Choisissez un type d\'essai dans la liste proposée.', 'err');
    document.getElementById('fEssai').value = '';
    return;
  }

  // Absence multi-jours = journées entières (pas d'horaire).
  // Absence même jour = durée facultative pour une absence courte / temporaire.
  const isMultiDayAbsence = isAbsence && absenceDates.length > 1;
  const absenceHasDuration = isAbsence && !isMultiDayAbsence && Number.isFinite(heures) && heures > 0 && !!startTime;
  if (isAbsence && !isMultiDayAbsence && heures > 0 && !startTime) {
    showMsg('saveMsg', 'Indiquez l’heure de début pour une absence courte avec durée.', 'err');
    return;
  }

  const baseEntry = {
    nom: user.nom,
    poste: user.poste,
    tache: isAbsence ? ABSENCE_TASK : tache,
    projet,
    client,
    heures: isAbsence ? (absenceHasDuration ? heures : 0) : heures,
    start_time: isAbsence ? (absenceHasDuration ? startTime : null) : startTime,
    end_time: isAbsence ? (absenceHasDuration ? calculatedFinishTime() : null) : calculatedFinishTime(),
    date_fin: isAbsence ? absenceAu : null,
    collaborators: isAbsence ? [] : getSelectedCollaboratorNames(),
    essai: (!isAbsence && LAB_ESSAI_TASKS.includes(tache)) ? essai : null,
    statut,
    desc
  };

  try {
    await fetch(`${serverUrl}/api/projets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nom: projet })
    });

    let response;
    let saved;
    if (editingEntryId) {
      response = await fetch(`${serverUrl}/api/entries/${encodeURIComponent(editingEntryId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...baseEntry, date: isAbsence ? absenceDu : date })
      });
      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.error || 'Échec de la mise à jour');
      }
      saved = await response.json();
      showMsg('saveMsg', isAbsence ? 'Absence mise à jour.' : 'Activité modifiée.', 'ok');
    } else if (isAbsence) {
      response = await fetch(`${serverUrl}/api/entries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...baseEntry, date: absenceDu })
      });
      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.error || 'Échec de l\'enregistrement de l\'absence');
      }
      saved = await response.json();
      const daysCount = absenceDates.length;
      const statusLabel = statut === 'Planifié' ? 'planifiée' : 'enregistrée';
      showMsg(
        'saveMsg',
        daysCount === 1
          ? (absenceHasDuration
            ? `Absence ${statusLabel} (${heures}h).`
            : `Absence ${statusLabel}.`)
          : `Absence ${statusLabel} du ${formatDate(absenceDu)} au ${formatDate(absenceAu)}.`,
        'ok'
      );
    } else {
      response = await fetch(`${serverUrl}/api/entries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...baseEntry, date })
      });
      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.error || 'Échec de l\'enregistrement');
      }
      saved = await response.json();
      const savedNames = (saved.collaborators || [])
        .map(c => c.nom)
        .filter(Boolean);
      showMsg(
        'saveMsg',
        savedNames.length
          ? `Activité enregistrée aussi pour ${savedNames.join(', ')}.`
          : 'Activité enregistrée.',
        'ok'
      );
    }

    resetEntryForm();
    refreshTodayList();
    refreshCheckinBadge();
    loadAutocompleteData();
  } catch (err) {
    showMsg('saveMsg', err.message || 'Erreur de base de données.', 'err');
    console.error(err);
  }
});

function resetEntryForm() {
  editingEntryId = null;
  document.getElementById('formTitle').textContent = 'Nouvelle activité';
  document.getElementById('saveBtn').textContent = "Enregistrer l'activité";
  document.getElementById('cancelEditBtn').classList.add('hidden');
  resetEndTime();
  document.getElementById('fDesc').value = '';
  document.getElementById('fTache').value = '';
  document.getElementById('fProjet').value = '';
  document.getElementById('fClient').value = '';
  populateCollaboratorList([]);
  setCollaboratorListEnabled(true);
  document.getElementById('fCollaboratorPoste').value = '';
  document.getElementById('fStatut').value = 'En cours';
  const du = document.getElementById('fAbsenceDu');
  const au = document.getElementById('fAbsenceAu');
  if (du) du.value = '';
  if (au) au.value = '';
  syncEssaiLabVisibility();
  syncAbsenceVisibility();
}

function startEditEntry(entry) {
  editingEntryId = entry.id;
  document.getElementById('formTitle').textContent = 'Modifier l\'activité';
  document.getElementById('saveBtn').textContent = 'Mettre à jour';
  document.getElementById('cancelEditBtn').classList.remove('hidden');

  document.getElementById('fDate').value = entry.date;
  const du = document.getElementById('fAbsenceDu');
  const au = document.getElementById('fAbsenceAu');
  if (du) du.value = entry.date || '';
  if (au) au.value = absenceEndDate(entry) || entry.date || '';
  resetEndTime(entry.heures, entry.start_time);
  document.getElementById('fProjet').value = entry.projet || '';
  document.getElementById('fClient').value = entry.client || '';
  populateCollaboratorList([]);
  setCollaboratorListEnabled(false);
  document.getElementById('fCollaboratorPoste').value = '';
  document.getElementById('fStatut').value = entry.statut || 'En cours';
  document.getElementById('fDesc').value = entry.desc || '';

  document.getElementById('fTache').value = entry.tache || '';
  syncEssaiLabVisibility(entry.essai || '');
  syncAbsenceVisibility();

  document.getElementById('fHeures').focus();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

document.getElementById('cancelEditBtn').addEventListener('click', () => {
  resetEntryForm();
  showMsg('saveMsg', '', '');
  document.getElementById('saveMsg').className = 'msg';
});

async function deleteEntry(id) {
  if (!confirm('Supprimer cette activité ?')) return;
  if (!isConnected) {
    showMsg('saveMsg', 'Hors ligne. Suppression impossible.', 'err');
    return;
  }

  try {
    const response = await fetch(
      `${serverUrl}/api/entries/${encodeURIComponent(id)}?nom=${encodeURIComponent(user.nom)}`,
      { method: 'DELETE' }
    );
    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(errData.error || 'Suppression échouée');
    }

    if (editingEntryId === id) {
      resetEntryForm();
    }
    showMsg('saveMsg', 'Activité supprimée.', 'ok');
    refreshTodayList();
    refreshCheckinBadge();
  } catch (err) {
    showMsg('saveMsg', err.message || 'Erreur lors de la suppression.', 'err');
    console.error(err);
  }
}

function entryHasEnded(entry) {
  if (!entry.end_time || entry.statut === 'Terminé') return false;
  const today = todayISO();
  if (entry.date < today) return true;
  if (entry.date > today) return false;

  const [hours, minutes] = entry.end_time.split(':').map(Number);
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes() >= hours * 60 + minutes;
}

async function finishEntry(entry) {
  try {
    const response = await fetch(`${serverUrl}/api/entries/${encodeURIComponent(entry.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...entry, nom: user.nom, statut: 'Terminé' })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Validation impossible.');
    showMsg('saveMsg', 'Activité validée comme terminée.', 'ok');
    refreshTodayList();
  } catch (err) {
    showMsg('saveMsg', err.message || 'Erreur lors de la validation.', 'err');
  }
}

// Refresh today list
async function refreshTodayList() {
  const box = document.getElementById('todayList');
  if (!serverUrl) {
    box.innerHTML = `<div class="empty">Non configuré</div>`;
    return;
  }

  const date = document.getElementById('fDate').value || todayISO();

  try {
    const url = `${serverUrl}/api/entries?caller=${encodeURIComponent(user.nom)}&nom=${encodeURIComponent(user.nom)}&du=${date}&au=${date}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error('API fetch failed');
    const mine = await response.json();
    todayEntriesCache = mine;

    if (mine.length === 0) {
      box.innerHTML = `<div class="empty">Aucune activité enregistrée pour cette date.</div>`;
      return;
    }

    let html = `<table><thead><tr><th>Tâche</th><th>Essai</th><th>Début</th><th>Fin</th><th>Projet</th><th>Client</th><th>Heures</th><th>Statut</th><th></th></tr></thead><tbody>`;
    mine.forEach(e => {
      const finishButton = (!isAbsenceTask(e.tache) && entryHasEnded(e))
        ? `<button type="button" class="btn-finish" data-finish-id="${escapeHtml(e.id)}">Valider terminé</button>`
        : '';
      html += `<tr>
        <td>${escapeHtml(e.tache)}</td>
        <td>${escapeHtml(e.essai || '—')}</td>
        <td>${escapeHtml(entryStartDateTime(e))}</td>
        <td>${escapeHtml(entryFinishDateTime(e))}</td>
        <td>${escapeHtml(absenceDisplayProjet(e))}</td>
        <td>${escapeHtml(absenceDisplayClient(e))}</td>
        <td>${escapeHtml(absenceHoursLabel(e))}</td>
        <td><span class="badge ${statutClass(displayStatut(e))}">${escapeHtml(displayStatut(e))}</span></td>
        <td>
          <div class="row-actions">
            ${finishButton}
            <button type="button" class="btn-edit" data-edit-id="${escapeHtml(e.id)}">Modifier</button>
            <button type="button" class="btn-delete" data-delete-id="${escapeHtml(e.id)}">Supprimer</button>
          </div>
        </td>
      </tr>`;
    });
    html += `</tbody></table>`;
    box.innerHTML = html;

    box.querySelectorAll('[data-edit-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const entry = todayEntriesCache.find(x => x.id === btn.dataset.editId);
        if (entry) startEditEntry(entry);
      });
    });
    box.querySelectorAll('[data-delete-id]').forEach(btn => {
      btn.addEventListener('click', () => deleteEntry(btn.dataset.deleteId));
    });
    box.querySelectorAll('[data-finish-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const entry = todayEntriesCache.find(x => x.id === btn.dataset.finishId);
        if (entry) finishEntry(entry);
      });
    });
  } catch (err) {
    box.innerHTML = `<div class="empty" style="color:var(--red);">Erreur lors de la récupération des données.</div>`;
  }
}

document.getElementById('fDate').addEventListener('change', refreshTodayList);

// Bind Recap filters change listeners
document.getElementById('filDu').addEventListener('change', refreshRecap);
document.getElementById('filAu').addEventListener('change', refreshRecap);

// Refresh recap graphs and listings
async function refreshRecap() {
  const recapTableBox = document.getElementById('recapTable');
  if (!serverUrl) {
    recapTableBox.innerHTML = `<div class="empty">Non configuré</div>`;
    return;
  }

  const du = document.getElementById('filDu').value;
  const au = document.getElementById('filAu').value;

  let url = `${serverUrl}/api/entries?caller=${encodeURIComponent(user.nom)}`;
  if (du) url += `&du=${du}`;
  if (au) url += `&au=${au}`;

  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error('API fetch failed');
    const filtered = await response.json();
    const myEntries = filtered.filter(e => e.nom === user.nom);
    const workedWith = (entries) => entries.filter(e =>
      entryCollaboratorNames(e).some(name => name !== user.nom && name !== e.nom)
    );

    const cardTlCollab = document.getElementById('cardTlCollab');
    const barCollabTitle = document.getElementById('barCollabTitle');
    const barCollabHint = document.getElementById('barCollabHint');

    const myCollabEntries = workedWith(myEntries);

    if (user.is_admin) {
      const memberEntries = filtered.filter(e => e.nom && e.nom !== user.nom);

      if (barCollabTitle) barCollabTitle.textContent = "Heures par membre d'équipe";
      barCollabHint?.classList.remove('hidden');
      cardTlCollab?.classList.remove('hidden');
      renderTeamMemberCollabs('barCollab', memberEntries);
      renderCollabDetails('barTlCollab', myCollabEntries);
    } else {
      if (barCollabTitle) barCollabTitle.textContent = 'Heures par collaborateur';
      barCollabHint?.classList.add('hidden');
      cardTlCollab?.classList.add('hidden');
      renderBars('barCollab', sumBy(myCollabEntries, 'collaborator_nom'));
    }

    // KPIs: always the logged-in user only
    const totalH = myEntries.reduce((s, e) => s + Number(e.heures || 0), 0);
    document.getElementById('kpiTotal').textContent = totalH.toFixed(1) + 'h';
    document.getElementById('kpiCount').textContent = myEntries.length;
    document.getElementById('kpiCollab').textContent = new Set(
      myCollabEntries.flatMap(e => entryCollaboratorNames(e))
    ).size;
    document.getElementById('kpiProj').textContent = new Set(myEntries.map(e => e.projet).filter(Boolean)).size;

    // Project chart: user's projects only
    renderBars('barProjet', sumBy(myEntries, 'projet'));

    // Populate Detailed Recap Table
    lastRecapEntries = filtered;
    if (filtered.length === 0) {
      recapTableBox.innerHTML = `<div class="empty">Aucune activité pour ces filtres.</div>`;
      return;
    }

    let html = `<table><thead><tr><th>Date</th><th>Employé</th><th>Poste</th><th>Collaborateur</th><th>Poste collaborateur</th><th>Tâche</th><th>Essai</th><th>Projet</th><th>Client</th><th>Heures</th><th>Statut</th><th>Action</th></tr></thead><tbody>`;
    filtered.forEach(e => {
      const editAction = e.nom === user.nom
        ? `<button class="action-btn edit" data-recap-edit="${escapeHtml(e.id)}">Modifier</button>`
        : '—';
      html += `<tr>
        <td>${formatDate(e.date)}</td>
        <td>${escapeHtml(e.nom)}</td>
        <td>${escapeHtml(e.poste)}</td>
        <td>${escapeHtml(e.collaborator_nom || 'Aucun')}</td>
        <td>${escapeHtml(e.collaborator_poste || 'Aucun')}</td>
        <td>${escapeHtml(e.tache)}</td>
        <td>${escapeHtml(e.essai || 'Aucun')}</td>
        <td>${escapeHtml(absenceDisplayProjet(e))}</td>
        <td>${escapeHtml(absenceDisplayClient(e))}</td>
        <td>${escapeHtml(absenceHoursLabel(e))}</td>
        <td><span class="badge ${statutClass(displayStatut(e))}">${escapeHtml(displayStatut(e))}</span></td>
        <td>${editAction}</td>
      </tr>`;
    });
    html += `</tbody></table>`;
    recapTableBox.innerHTML = html;

    recapTableBox.querySelectorAll('[data-recap-edit]').forEach(button => {
      button.addEventListener('click', () => {
        const entry = filtered.find(item => String(item.id) === button.dataset.recapEdit);
        if (!entry) return;
        document.querySelector('.tab[data-tab="saisie"]').click();
        startEditEntry(entry);
      });
    });
  } catch (err) {
    lastRecapEntries = [];
    recapTableBox.innerHTML = `<div class="empty" style="color:var(--red);">Erreur lors du rafraîchissement du récapitulatif.</div>`;
    console.error(err);
  }
}

function csvEscape(val) {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function exportRecapCsv() {
  if (!lastRecapEntries.length) {
    alert('Aucune donnée à exporter pour ces filtres.');
    return;
  }
  const header = [
    'Date', 'Employé', 'Poste', 'Collaborateur', 'Poste collaborateur',
    'Tâche', 'Essai', 'Projet', 'Client', 'Heures', 'Statut', 'Description'
  ];
  const rows = lastRecapEntries.map(e => [
    e.date, e.nom, e.poste, e.collaborator_nom || 'Aucun',
    e.collaborator_poste || 'Aucun', e.tache, e.essai || 'Aucun', e.projet, e.client || '',
    e.heures, e.statut, e.desc || ''
  ].map(csvEscape).join(','));
  const csv = '\uFEFF' + [header.join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `resens-recap-${todayISO()}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

document.getElementById('exportCsvBtn')?.addEventListener('click', exportRecapCsv);

function sumBy(entries, key) {
  const map = {};
  entries.forEach(e => { map[e[key]] = (map[e[key]] || 0) + e.heures; });
  return Object.entries(map).sort((a, b) => b[1] - a[1]);
}

function activityWhatLabel(entry) {
  const parts = [entry.tache];
  if (entry.essai) parts.push(entry.essai);
  if (entry.projet) parts.push(entry.projet);
  return parts.filter(Boolean).join(' · ');
}

function entryCollaboratorNames(entry) {
  if (Array.isArray(entry.collaborators) && entry.collaborators.length) {
    return entry.collaborators.map(c => c.nom).filter(Boolean);
  }
  if (entry.collaborator_nom && String(entry.collaborator_nom).trim()) {
    return String(entry.collaborator_nom).split(',').map(s => s.trim()).filter(Boolean);
  }
  return [];
}

function aggregateCollabDetails(entries) {
  const map = {};
  entries.forEach(e => {
    const names = entryCollaboratorNames(e).filter(name => name !== e.nom && name !== user?.nom);
    if (!names.length) return;
    const what = activityWhatLabel(e);
    names.forEach(withWho => {
      const key = `${withWho}\n${what}`;
      map[key] = (map[key] || 0) + Number(e.heures || 0);
    });
  });
  return Object.entries(map)
    .map(([key, heures]) => {
      const [withWho, what] = key.split('\n');
      return { withWho, what, heures };
    })
    .sort((a, b) => b.heures - a.heures);
}

function isSoloEntry(e) {
  return entryCollaboratorNames(e).length === 0;
}

function aggregateSoloDetails(entries) {
  const map = {};
  entries.filter(isSoloEntry).forEach(e => {
    const what = activityWhatLabel(e);
    map[what] = (map[what] || 0) + Number(e.heures || 0);
  });
  return Object.entries(map)
    .map(([what, heures]) => ({ what, heures }))
    .sort((a, b) => b.heures - a.heures);
}

function renderTeamMemberCollabs(containerId, memberEntries) {
  const box = document.getElementById(containerId);
  if (!box) return;
  if (!memberEntries.length) {
    box.innerHTML = `<div class="empty">Pas de données.</div>`;
    return;
  }

  const byMember = {};
  memberEntries.forEach(e => {
    if (!byMember[e.nom]) byMember[e.nom] = [];
    byMember[e.nom].push(e);
  });

  const members = Object.entries(byMember).sort((a, b) => {
    const ha = a[1].reduce((s, e) => s + Number(e.heures || 0), 0);
    const hb = b[1].reduce((s, e) => s + Number(e.heures || 0), 0);
    return hb - ha;
  });
  const max = Math.max(
    ...members.map(([, es]) => es.reduce((s, e) => s + Number(e.heures || 0), 0)),
    0
  );

  box.innerHTML = members.map(([nom, entries]) => {
    const total = entries.reduce((s, e) => s + Number(e.heures || 0), 0);
    const pct = max > 0 ? (total / max * 100) : 0;
    const collabs = aggregateCollabDetails(entries);
    const solos = aggregateSoloDetails(entries);
    const soloMax = Math.max(...solos.map(s => s.heures), 0);

    const collabHtml = collabs.map(c => `
      <div class="collab-detail-row">
        <div class="collab-detail-text">
          <span class="collab-with">avec ${escapeHtml(c.withWho)}</span>
          <span class="collab-what">${escapeHtml(c.what)}</span>
        </div>
        <div class="collab-detail-h">${c.heures.toFixed(1)}h</div>
      </div>
    `).join('');

    const soloHtml = solos.map(s => {
      const soloPct = soloMax > 0 ? (s.heures / soloMax * 100) : 0;
      return `
        <div class="solo-bar-row">
          <div class="collab-detail-text">
            <span class="collab-with">Seul</span>
            <span class="collab-what">${escapeHtml(s.what)}</span>
          </div>
          <div class="solo-bar-track"><div class="bar-fill solo-fill" style="width:${soloPct}%"></div></div>
          <div class="collab-detail-h">${s.heures.toFixed(1)}h</div>
        </div>
      `;
    }).join('');

    let details = collabHtml + soloHtml;
    if (!details) {
      details = `<div class="collab-detail-empty">Aucune activité</div>`;
    }

    return `
      <div class="member-collab-block">
        <div class="bar-row">
          <div class="bar-label" title="${escapeHtml(nom)}">${escapeHtml(nom)}</div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          <div class="bar-val">${total.toFixed(1)}h</div>
        </div>
        <div class="collab-details">${details}</div>
      </div>
    `;
  }).join('');
}

function renderCollabDetails(containerId, entries) {
  const box = document.getElementById(containerId);
  if (!box) return;
  const collabs = aggregateCollabDetails(entries);
  if (!collabs.length) {
    box.innerHTML = `<div class="empty">Pas de données.</div>`;
    return;
  }
  const max = Math.max(...collabs.map(c => c.heures), 0);
  box.innerHTML = collabs.map(c => {
    const pct = max > 0 ? (c.heures / max * 100) : 0;
    return `
      <div class="member-collab-block">
        <div class="bar-row">
          <div class="bar-label" title="${escapeHtml(c.withWho)}">${escapeHtml(c.withWho)}</div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          <div class="bar-val">${c.heures.toFixed(1)}h</div>
        </div>
        <div class="collab-details">
          <div class="collab-detail-row">
            <div class="collab-detail-text">
              <span class="collab-what">${escapeHtml(c.what)}</span>
            </div>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

function renderBars(containerId, pairs) {
  const box = document.getElementById(containerId);
  if (!box) return;
  if (pairs.length === 0) {
    box.innerHTML = `<div class="empty">Pas de données.</div>`;
    return;
  }
  const max = Math.max(...pairs.map(p => p[1]));
  box.innerHTML = pairs.map(([label, val]) => {
    const pct = max > 0 ? (val / max * 100) : 0;
    return `<div class="bar-row">
      <div class="bar-label" title="${escapeHtml(label)}">${escapeHtml(label)}</div>
      <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
      <div class="bar-val">${val.toFixed(1)}h</div>
    </div>`;
  }).join('');
}

// Start app
document.addEventListener('DOMContentLoaded', initApp);
