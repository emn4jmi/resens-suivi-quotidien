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
let knownProjects = [];
let knownClients = [];
let knownProjectClients = []; // [{ projet, client }] : client habituel de chaque projet
let rolesLoaded = false;
let editingEntryId = null;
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
  if (!wrap || !input) return;
  const tache = document.getElementById('fTache').value.trim();
  const show = LAB_ESSAI_TASKS.includes(tache) && !isAbsenceTask(tache);
  wrap.classList.toggle('hidden', !show);
  if (!show) {
    input.value = '';
    return;
  }
  const options = labEssaisForCurrentUser();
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
      knownProjects = await projResponse.json();
    }

    // Load clients list
    const clientResponse = await fetch(`${serverUrl}/api/clients`);
    if (clientResponse.ok) knownClients = await clientResponse.json();

    // Usual client of each project (auto-fills the client field)
    const projectClientResponse = await fetch(`${serverUrl}/api/project-clients`);
    if (projectClientResponse.ok) knownProjectClients = await projectClientResponse.json();
  } catch (err) {
    console.error('Error fetching autocomplete data:', err);
  }
}

// Populate searchable task suggestions; the input also accepts new values
function populateTacheSelect(role) {
  const list = document.getElementById('tachesList');
  if (!list) return; // la liste <datalist> n'existe plus dans index.html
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

      if (response.status === 403) {
        const { error } = await response.json().catch(() => ({}));
        showMsg('loginMsg', error || 'Compte non autorisé.', 'err');
        return;
      }
      if (!response.ok) {
        throw new Error('Server rejected login');
      }

      const resData = await response.json();
      await moveMenuToNewName(nom, resData.user.nom);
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
  resetProjectBoard();
  adminRequest++;
  adminEntries = [];
  ['barProjet', 'barCollab', 'dailyHoursList', 'nameDupList'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = '';
  });
}

function showSaisieTab() {
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  const saisieTab = document.querySelector('.tab[data-tab="saisie"]');
  if (saisieTab) saisieTab.classList.add('active');
  document.getElementById('tab-saisie')?.classList.remove('hidden');
  document.getElementById('tab-recap')?.classList.add('hidden');
  document.getElementById('tab-admin')?.classList.add('hidden');
  document.getElementById('tab-it')?.classList.add('hidden');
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
  if (!user) return; // compte refusé : retour à l'écran de connexion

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

// Compte renommé par l'IT : le menu personnel, rangé par nom, suit la personne
async function moveMenuToNewName(oldNom, newNom) {
  if (!oldNom || !newNom || oldNom === newNom) return;
  const { menus } = await window.api.getSettings();
  if (!menus?.[oldNom] || menus[newNom]) return;
  const { [oldNom]: menu, ...others } = menus;
  await window.api.saveSettings({ menus: { ...others, [newNom]: menu } });
}

async function refreshUserFromServer() {
  if (!user?.nom || !user?.poste || !serverUrl) return;
  try {
    const response = await fetch(`${serverUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nom: user.nom, poste: user.poste })
    });
    if (response.status === 403) { // compte désactivé ou supprimé
      const { error } = await response.json().catch(() => ({}));
      await switchAccount();
      showMsg('loginMsg', error || 'Compte non autorisé.', 'err');
      return;
    }
    if (!response.ok) return;
    const data = await response.json();
    if (data.user) {
      await moveMenuToNewName(user.nom, data.user.nom);
      user = data.user;
      await window.api.saveSettings({ user });
    }
  } catch (err) {
    console.warn('Could not refresh user/admin status:', err);
  }
}

function updateHeaderWhoBox() {
  const whoBox = document.getElementById('whoBox');
  let adminBadge = '';
  if (user.is_super_admin) {
    adminBadge = ` <span class="badge superadmin" style="margin-left:6px;">Super Admin</span>`;
  } else if (user.is_admin) {
    adminBadge = ` <span class="badge termine" style="margin-left:6px;">Responsable équipe</span>`;
  }
  whoBox.title = 'Ctrl+Shift+L : changer de compte';
  whoBox.innerHTML = `
    <b>${escapeHtml(user.nom)}</b>${adminBadge}<br>
    <span>${escapeHtml(user.poste)}</span>
    <div class="action-links">
      <span class="action-link" id="settingsLink">⚙️ Config</span>
    </div>
  `;

  document.getElementById('adminTabBtn').classList.toggle('hidden', !user.is_admin);
  document.getElementById('itTabBtn')?.classList.toggle('hidden', !user.is_it_dev);
  // Super Admin : pas de saisie personnelle, il consulte le temps des équipes (onglet Admin)
  const consultOnly = !!user.is_super_admin;
  document.getElementById('saisieTabBtn')?.classList.toggle('hidden', consultOnly);
  document.getElementById('recapTabBtn')?.classList.toggle('hidden', consultOnly);
  if (consultOnly) document.getElementById('adminTabBtn')?.click();
  document.querySelector('#appScreen .tabs')?.classList.toggle('hidden', consultOnly && !user.is_it_dev); // un seul onglet : inutile de l'afficher
  startNotifications();

  document.getElementById('settingsLink').addEventListener('click', () => {
    window.api.openSettingsDialog();
  });
}

// Log out the current account and go back to the identification screen
async function switchAccount() {
  if (!user) return; // already on the login screen
  resetEntryForm();
  user = null;
  await window.api.saveSettings({ user: null });
  resetAdminPanels();
  showSaisieTab();
  document.getElementById('appScreen').classList.add('hidden');
  document.getElementById('loginScreen').classList.remove('hidden');
  document.getElementById('adminTabBtn').classList.add('hidden');
  document.getElementById('itTabBtn')?.classList.add('hidden');
  document.getElementById('saisieTabBtn')?.classList.remove('hidden');
  document.getElementById('recapTabBtn')?.classList.remove('hidden');
  stopNotifications();
  document.getElementById('loginNom').value = '';
  document.getElementById('loginPoste').value = '';
  document.getElementById('posteAutreWrap').classList.add('hidden');
  document.getElementById('loginMsg').className = 'msg hidden';
  loadAutocompleteData();
  document.getElementById('loginNom').focus();
}

// Keyboard shortcut: Ctrl+Shift+L = switch account
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'l') {
    e.preventDefault();
    if (!e.repeat) switchAccount();
  }
});

// Helper to show forms alerts
function showMsg(elementId, text, type) {
  // Le panneau de saisie se ferme après un succès : confirmation en toast
  // (et les erreurs aussi quand le panneau est fermé, ex. suppression depuis le calendrier)
  if (elementId === 'saveMsg' && text && (type === 'ok'
    || (typeof isDrawerOpen === 'function' && !isDrawerOpen()))) {
    showToast(text);
    return;
  }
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
    document.getElementById('tab-it')?.classList.toggle('hidden', which !== 'it');
    if (which === 'it') {
      refreshAccounts();
      refreshProjectAuthors();
      refreshNameDuplicates();
      refreshNotifications({ markRead: true });
    }
    
    if (which === 'recap') {
      refreshRecap();
    }
    if (which === 'admin') {
      const teamTitle = document.getElementById('teamAdminTitle');
      if (teamTitle) teamTitle.textContent = user.team?.name || 'Mon équipe';
      refreshAdminTab();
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

// ── Admin: "Statistiques équipe" (hours per project/client + per team member) ──
let adminBarView = 'projet';        // 'projet' | 'client'
let adminRequest = 0;
let adminEntries = [];              // last loaded entries (period + team)
const adminOpenMembers = new Set(); // members whose detail is expanded
const ADMIN_TOP_BARS = 10;

function initAdminFilters() {
  const du = document.getElementById('adminChartDu');
  const au = document.getElementById('adminChartAu');
  if (du && au && (!du.value || !au.value)) setAdminPeriod('week');
  const dh = document.getElementById('dailyHoursDate');
  if (dh && !dh.value) dh.value = todayISO();

  const teamWrap = document.getElementById('adminChartTeamWrapper');
  if (teamWrap) teamWrap.style.display = user?.is_super_admin ? '' : 'none';
  document.getElementById('adminTeamName').textContent = user?.is_super_admin ? '' : (user?.team?.name || '');
  // The daily-hours endpoint is Super Admin only; it replaces "sans saisie aujourd'hui"
  document.getElementById('cardDailyHours')?.classList.toggle('hidden', !user?.is_super_admin);
  document.getElementById('cardMissedToday')?.classList.toggle('hidden', !!user?.is_super_admin);
}

function adminPeriodRange(period) {
  const today = todayISO();
  if (period === 'today') return { du: today, au: today };
  if (period === 'lastweek') {
    const d = new Date(`${weekBounds().monday}T12:00:00`);
    d.setDate(d.getDate() - 7);
    const w = weekBounds(d.toLocaleDateString('en-CA'));
    return { du: w.monday, au: w.sunday };
  }
  if (period === 'month') {
    const [y, m] = today.split('-').map(Number);
    const last = new Date(y, m, 0).getDate();
    return { du: `${y}-${String(m).padStart(2, '0')}-01`, au: `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}` };
  }
  const w = weekBounds();
  return { du: w.monday, au: w.sunday };
}

function setAdminPeriod(period) {
  const { du, au } = adminPeriodRange(period);
  document.getElementById('adminChartDu').value = du;
  document.getElementById('adminChartAu').value = au;
  syncAdminPeriodSeg();
}

// Highlights the preset matching the dates (none when dates were picked by hand)
function syncAdminPeriodSeg() {
  const du = document.getElementById('adminChartDu')?.value;
  const au = document.getElementById('adminChartAu')?.value;
  document.querySelectorAll('#adminPeriodSeg [data-period]').forEach(b => {
    const r = adminPeriodRange(b.dataset.period);
    b.classList.toggle('on', r.du === du && r.au === au);
  });
}

function adminTeamFilter() {
  if (!user?.is_super_admin) return '';
  return document.getElementById('adminChartTeamSelector')?.value || 'all';
}

function adminFmtH(h) {
  const v = Math.round(h * 10) / 10;
  return `${Number.isInteger(v) ? v : v.toFixed(1).replace('.', ',')} h`;
}

// « Presse 1200T » et « presse 1200t » : un seul projet dans les statistiques et l'export
function mergeSpellings(entries) {
  const first = { projet: new Map(), client: new Map() };
  const same = (field, value) => {
    const text = String(value ?? '').trim();
    const key = text.toLowerCase();
    if (!first[field].has(key)) first[field].set(key, text);
    return first[field].get(key);
  };
  return entries.map(e => ({ ...e, projet: same('projet', e.projet), client: same('client', e.client) }));
}

async function refreshAdminCharts() {
  const projBox = document.getElementById('barProjet');
  const memberBox = document.getElementById('barCollab');
  const summary = document.getElementById('adminSummary');
  if (!projBox || !memberBox) return;
  if (!serverUrl || !user?.is_admin) {
    projBox.innerHTML = memberBox.innerHTML = `<div class="empty">Accès réservé aux administrateurs.</div>`;
    return;
  }

  const du = document.getElementById('adminChartDu')?.value;
  const au = document.getElementById('adminChartAu')?.value;
  const team = adminTeamFilter();
  let url = `${serverUrl}/api/entries?caller=${encodeURIComponent(user.nom)}`;
  if (du) url += `&du=${du}`;
  if (au) url += `&au=${au}`;
  if (team) url += `&team=${encodeURIComponent(team)}`;

  projBox.classList.add('ad-loading');
  memberBox.classList.add('ad-loading');
  const request = ++adminRequest;
  if (!adminEntries.length) projBox.innerHTML = memberBox.innerHTML = `<div class="empty">Chargement…</div>`;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error('fetch failed');
    const entries = await response.json();
    if (request !== adminRequest || !user) return; // une demande plus récente est en cours
    // Work done in the period, by people other than the caller
    adminEntries = mergeSpellings(entries.filter(e => e.nom && e.nom !== user.nom
      && (!du || e.date >= du) && (!au || e.date <= au)));
    const work = adminEntries.filter(e => !isAbsenceTask(e.tache));
    const total = realHours(work);
    const people = new Set(work.map(e => e.nom)).size;
    const projects = new Set(work.map(e => String(e.projet || '').trim().toLowerCase()).filter(Boolean)).size;
    if (summary) {
      summary.innerHTML = work.length
        ? `<b>${adminFmtH(total)}</b> saisies par <b>${people}</b> personne${people > 1 ? 's' : ''} sur <b>${projects}</b> projet${projects > 1 ? 's' : ''}, du ${formatDate(du)} au ${formatDate(au)}.`
        : `Aucune activité saisie du ${formatDate(du)} au ${formatDate(au)}.`;
    }
    renderAdminBreakdown();
    renderAdminMembers();
    refreshProjectBoard(entries);
  } catch (err) {
    console.error('refreshAdminCharts failed', err);
    if (request !== adminRequest) return;
    adminEntries = [];
    projectBoardFailed();
    if (summary) summary.textContent = '';
    projBox.innerHTML = memberBox.innerHTML =
      `<div class="empty" style="color:var(--red);">Erreur lors du chargement des statistiques.</div>`;
  } finally {
    projBox.classList.remove('ad-loading');
    memberBox.classList.remove('ad-loading');
  }
}

function adminBarRow(label, hours, max, extraClass = '') {
  const pct = max > 0 ? Math.max(1.5, hours / max * 100) : 0;
  return `<div class="ad-bar ${extraClass}">
    <span class="ad-bar-label" title="${escapeHtml(label)}">${escapeHtml(label)}</span>
    <span class="ad-bar-track"><span class="ad-bar-fill" style="width:${pct}%"></span></span>
    <span class="ad-bar-val">${adminFmtH(hours)}</span>
  </div>`;
}

// Hours per project or client: top 10, the rest folded into "Autres".
// Click a row to see who worked on it; click "Autres" to list the remaining ones.
const adminOpenGroups = new Set();
let adminShowAllGroups = false;

function renderAdminBreakdown() {
  const box = document.getElementById('barProjet');
  const title = document.getElementById('barProjetTitle');
  if (!box) return;
  if (title) title.textContent = adminBarView === 'client' ? 'Heures par client' : 'Heures par projet';
  const key = adminBarView;
  const pairs = sumBy(adminEntries, key);
  if (!pairs.length) {
    box.innerHTML = `<div class="empty">Pas de données.</div>`;
    return;
  }
  const emptyLabel = key === 'client' ? 'Sans client' : 'Sans projet';
  const work = adminEntries.filter(e => !isAbsenceTask(e.tache));
  const max = pairs[0][1];

  const groupRow = ([label, hours]) => {
    const id = `${key}|${label}`;
    const open = adminOpenGroups.has(id);
    const mine = work.filter(e => (String(e[key] ?? '').trim() || emptyLabel) === label);
    const byPerson = new Map();
    mine.forEach(e => {
      if (!byPerson.has(e.nom)) byPerson.set(e.nom, { nom: e.nom, poste: e.poste, list: [] });
      byPerson.get(e.nom).list.push(e);
    });
    const people = [...byPerson.values()]
      .map(p => ({ ...p, hours: realHours(p.list), tasks: [...new Set(p.list.map(e => e.tache).filter(Boolean))] }))
      .sort((x, y) => y.hours - x.hours || x.nom.localeCompare(y.nom));
    const other = key === 'client' ? 'projet' : 'client';
    const sub = [...new Set(mine.map(e => String(e[other] || '').trim()).filter(Boolean))];
    const rows = people.map(p => `
      <div class="ad-item">
        <span class="ad-item-what" title="${escapeHtml(p.poste || '')}">${escapeHtml(p.nom)}</span>
        <span class="ad-item-with ad-solo" title="${escapeHtml(p.tasks.join(', '))}">${escapeHtml(p.tasks.slice(0, 2).join(', '))}${p.tasks.length > 2 ? ` +${p.tasks.length - 2}` : ''}</span>
        <span class="ad-item-h">${adminFmtH(p.hours)}</span>
      </div>`).join('');
    const subLine = sub.length
      ? `<div class="ad-item ad-sub">${key === 'client' ? 'Projets' : 'Client'} : ${escapeHtml(sub.join(', '))}</div>` : '';
    const pct = max > 0 ? Math.max(1.5, hours / max * 100) : 0;
    return `<div class="ad-member${open ? ' open' : ''}">
      <button type="button" class="ad-bar ad-member-row" data-group="${escapeHtml(id)}" aria-expanded="${open}">
        <span class="ad-bar-label" title="${escapeHtml(label)} — ${people.length} personne${people.length > 1 ? 's' : ''}"><span class="ad-chev" aria-hidden="true">›</span>${escapeHtml(label)}<span class="ad-count">${people.length}</span></span>
        <span class="ad-bar-track"><span class="ad-bar-fill" style="width:${pct}%"></span></span>
        <span class="ad-bar-val">${adminFmtH(hours)}</span>
      </button>
      <div class="ad-items">${subLine}${rows}</div>
    </div>`;
  };

  const showAll = adminShowAllGroups || pairs.length <= ADMIN_TOP_BARS + 1;
  const shown = showAll ? pairs : pairs.slice(0, ADMIN_TOP_BARS);
  const rest = pairs.slice(shown.length);
  const restH = rest.reduce((sum, [, h]) => sum + h, 0);
  let html = shown.map(groupRow).join('');
  if (rest.length) {
    html += `<button type="button" class="ad-bar ad-bar-other ad-more" data-more="1" title="Afficher les ${rest.length} autres">
      <span class="ad-bar-label"><span class="ad-chev" aria-hidden="true">›</span>Autres (${rest.length})</span>
      <span class="ad-bar-track"><span class="ad-bar-fill" style="width:${max > 0 ? Math.max(1.5, Math.min(100, restH / max * 100)) : 0}%"></span></span>
      <span class="ad-bar-val">${adminFmtH(restH)}</span>
    </button>`;
  } else if (adminShowAllGroups && pairs.length > ADMIN_TOP_BARS + 1) {
    html += `<button type="button" class="ad-less" data-less="1">Afficher moins</button>`;
  }
  box.innerHTML = html;
}

// One row per member; click opens what they worked on (task · project, with whom)
function renderAdminMembers() {
  const box = document.getElementById('barCollab');
  if (!box) return;
  const byMember = new Map();
  adminEntries.forEach(e => {
    if (!byMember.has(e.nom)) byMember.set(e.nom, { nom: e.nom, poste: e.poste, hours: 0, absences: 0, items: new Map() });
    const m = byMember.get(e.nom);
    if (isAbsenceTask(e.tache)) { m.absences += 1; return; }
    const h = Number(e.heures) || 0;
    m.hours += h;
    const what = [e.tache, e.projet].filter(Boolean).join(' · ') || '—';
    const withWho = (e.collaborators || []).map(c => c.nom).join(', ');
    const key = `${what}|${withWho}`;
    if (!m.items.has(key)) m.items.set(key, { what, withWho, client: e.client || '', hours: 0 });
    m.items.get(key).hours += h;
  });
  byMember.forEach(m => { m.hours = realHours(adminEntries.filter(e => e.nom === m.nom && !isAbsenceTask(e.tache))); });
  const members = [...byMember.values()].sort((a, b) => b.hours - a.hours || a.nom.localeCompare(b.nom));
  if (!members.length) {
    box.innerHTML = `<div class="empty">Pas de données.</div>`;
    return;
  }
  const max = Math.max(...members.map(m => m.hours), 0);

  box.innerHTML = members.map(m => {
    const open = adminOpenMembers.has(m.nom);
    const pct = max > 0 ? Math.max(m.hours > 0 ? 1.5 : 0, m.hours / max * 100) : 0;
    const items = [...m.items.values()].sort((a, b) => b.hours - a.hours);
    const rows = items.map(it => `
      <div class="ad-item">
        <span class="ad-item-what" title="${escapeHtml(it.what)}${it.client ? ` — ${escapeHtml(it.client)}` : ''}">${escapeHtml(it.what)}</span>
        ${it.withWho ? `<span class="ad-item-with" title="avec ${escapeHtml(it.withWho)}">avec ${escapeHtml(it.withWho)}</span>` : '<span class="ad-item-with ad-solo">seul</span>'}
        <span class="ad-item-h">${adminFmtH(it.hours)}</span>
      </div>`).join('');
    const absTag = m.absences ? `<span class="ad-tag" title="Absence(s) sur la période">absence</span>` : '';
    return `<div class="ad-member${open ? ' open' : ''}">
      <button type="button" class="ad-bar ad-member-row" data-nom="${escapeHtml(m.nom)}" aria-expanded="${open}">
        <span class="ad-bar-label" title="${escapeHtml(m.nom)} — ${escapeHtml(m.poste || '')}"><span class="ad-chev" aria-hidden="true">›</span>${escapeHtml(m.nom)}${absTag}</span>
        <span class="ad-bar-track"><span class="ad-bar-fill" style="width:${pct}%"></span></span>
        <span class="ad-bar-val">${adminFmtH(m.hours)}</span>
      </button>
      <div class="ad-items">${rows || '<div class="ad-item ad-empty">Uniquement des absences sur la période.</div>'}</div>
    </div>`;
  }).join('');
}

// ── Admin: export the current statistics (period + team) to an Excel workbook ──
// Minimal .xlsx writer (ZIP "stored" + SpreadsheetML), no library needed.
const XLSX_CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function xlsxCrc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = XLSX_CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function xlsxZip(files) {
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = enc.encode(f.data);
    const crc = xlsxCrc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)],
    { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// sheets: [{ name, widths: [..], rows: [[cell, ...], ...] }] — first row is the header
function buildXlsx(sheets) {
  const x = v => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const col = i => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
  const sheetXml = sh => {
    const rows = sh.rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => {
      const ref = `${col(c)}${r + 1}`;
      const style = r === 0 ? ' s="1"' : (typeof v === 'number' && !Number.isInteger(v) ? ' s="2"' : '');
      if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${style}><v>${v}</v></c>`;
      return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${x(v)}</t></is></c>`;
    }).join('')}</row>`).join('');
    const cols = (sh.widths || []).map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
    const last = `${col(Math.max(0, sh.rows[0].length - 1))}${sh.rows.length}`;
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${rows}</sheetData><autoFilter ref="A1:${last}"/></worksheet>`;
  };
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${x(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.0#"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1B3759"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s) }))
  ];
  return xlsxZip(files);
}

function exportAdminXlsx() {
  if (!adminEntries.length) {
    showToast('Aucune donnée à exporter pour cette période.');
    return;
  }
  const du = document.getElementById('adminChartDu')?.value || '';
  const au = document.getElementById('adminChartAu')?.value || '';
  const round = h => Math.round(h * 100) / 100;
  const work = adminEntries.filter(e => !isAbsenceTask(e.tache));
  const label = (e, k) => String(e[k] ?? '').trim() || (k === 'client' ? 'Sans client' : 'Sans projet');
  const groupBy = (list, keyFn) => {
    const m = new Map();
    list.forEach(e => { const k = keyFn(e); if (!m.has(k)) m.set(k, []); m.get(k).push(e); });
    return m;
  };

  const members = [...groupBy(adminEntries, e => e.nom).entries()].map(([nom, list]) => {
    const w = list.filter(e => !isAbsenceTask(e.tache));
    const absDays = list.filter(e => isAbsenceTask(e.tache)).length;
    return [nom, list[0].poste || '', round(realHours(w)), w.length,
      new Set(w.map(e => label(e, 'projet'))).size, absDays];
  }).sort((a, b) => b[2] - a[2]);

  const byProject = [...groupBy(work, e => label(e, 'projet')).entries()].map(([p, list]) => [
    p, [...new Set(list.map(e => String(e.client || '').trim()).filter(Boolean))].join(', '),
    round(list.reduce((s, e) => s + (Number(e.heures) || 0), 0)),
    new Set(list.map(e => e.nom)).size,
    [...new Set(list.map(e => e.nom))].join(', ')
  ]).sort((a, b) => b[2] - a[2]);

  const byClient = [...groupBy(work, e => label(e, 'client')).entries()].map(([c, list]) => [
    c, round(list.reduce((s, e) => s + (Number(e.heures) || 0), 0)),
    new Set(list.map(e => label(e, 'projet'))).size,
    new Set(list.map(e => e.nom)).size,
    [...new Set(list.map(e => e.nom))].join(', ')
  ]).sort((a, b) => b[1] - a[1]);

  const endTime = e => {
    if (e.end_time) return e.end_time;
    const m = /^(\d{1,2}):(\d{2})/.exec(e.start_time || '');
    if (!m || !(Number(e.heures) > 0)) return '';
    const t = (+m[1] * 60 + +m[2] + Math.round(Number(e.heures) * 60)) % 1440;
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };
  const activities = [...adminEntries].sort((a, b) =>
    a.date.localeCompare(b.date) || a.nom.localeCompare(b.nom) || String(a.start_time || '').localeCompare(String(b.start_time || '')))
    .map(e => [
      formatDate(e.date), e.nom, e.poste || '', e.tache || '', e.essai || '', e.projet || '', e.client || '',
      e.start_time || '', endTime(e), round(Number(e.heures) || 0), e.statut || '',
      (e.collaborators || []).map(c => c.nom).join(', '), e.desc || ''
    ]);

  const teamOpt = document.getElementById('adminChartTeamSelector');
  const teamName = user?.is_super_admin && teamOpt?.value && teamOpt.value !== 'all'
    ? teamOpt.selectedOptions[0].textContent : (user?.is_super_admin ? 'Toutes les équipes' : (user?.team?.name || ''));

  const blob = buildXlsx([
    { name: 'Par membre', widths: [28, 30, 14, 12, 12, 12],
      rows: [['Membre', 'Poste', 'Heures', 'Activités', 'Projets', 'Absences'], ...members] },
    { name: 'Par projet', widths: [45, 30, 12, 12, 60],
      rows: [['Projet', 'Client', 'Heures', 'Personnes', 'Qui'], ...byProject] },
    { name: 'Par client', widths: [30, 12, 12, 12, 60],
      rows: [['Client', 'Heures', 'Projets', 'Personnes', 'Qui'], ...byClient] },
    { name: 'Activités', widths: [12, 24, 24, 36, 18, 36, 20, 8, 8, 9, 12, 30, 50],
      rows: [['Date', 'Membre', 'Poste', 'Tâche', 'Essai', 'Projet', 'Client', 'Début', 'Fin', 'Heures', 'Statut', 'Avec', 'Description'], ...activities] }
  ]);
  const safe = s => s.replace(/[^\w\-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `RESENS-statistiques-${du}_${au}${teamName ? '-' + safe(teamName.normalize('NFD').replace(/[\u0300-\u036f]/g, '')) : ''}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  showToast('Fichier Excel exporté.');
}
document.getElementById('exportAdminXlsxBtn')?.addEventListener('click', exportAdminXlsx);

// ── Admin: hours entered per person for one day (Super Admin) ──
async function refreshDailyHours() {
  const box = document.getElementById('dailyHoursList');
  const summary = document.getElementById('dailyHoursSummary');
  if (!box || !serverUrl || !user?.is_super_admin) return;
  const date = document.getElementById('dailyHoursDate')?.value || todayISO();
  const team = adminTeamFilter();

  box.innerHTML = `<div class="empty">Chargement…</div>`;
  try {
    let url = `${serverUrl}/api/daily-hours-status?caller=${encodeURIComponent(user.nom)}&date=${date}`;
    if (team) url += `&team=${encodeURIComponent(team)}`;
    const response = await fetch(url);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'fetch failed');
    const d = new Date(`${date}T12:00:00`);
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    const goal = weekend ? 0 : expectedDailyHours(d.getMonth());
    const users = (data.users || []).map(u => {
      const h = Number(u.totalHours) || 0;
      const status = !goal ? 'none' : h >= goal ? 'good' : h > 0 ? 'warn' : 'bad';
      return { ...u, h, status };
    });
    const rank = { bad: 0, warn: 1, good: 2, none: 3 };
    users.sort((a, b) => rank[a.status] - rank[b.status] || a.h - b.h || a.nom.localeCompare(b.nom));
    if (!users.length) {
      if (summary) summary.textContent = '';
      box.innerHTML = `<div class="empty">Aucun collaborateur actif.</div>`;
      return;
    }
    const count = s => users.filter(u => u.status === s).length;
    if (summary) {
      summary.innerHTML = goal
        ? `${formatDate(date)} · objectif <b>${adminFmtH(goal)}</b> : <span class="ad-st good">✓ ${count('good')} complet${count('good') > 1 ? 's' : ''}</span> <span class="ad-st warn">◐ ${count('warn')} incomplet${count('warn') > 1 ? 's' : ''}</span> <span class="ad-st bad">✕ ${count('bad')} sans saisie</span>`
        : `${formatDate(date)} est un week-end : pas d'objectif ce jour-là.`;
    }
    const labels = { good: '✓ Complet', warn: '◐ Incomplet', bad: '✕ Aucune saisie', none: '—' };
    box.innerHTML = `<div class="ad-daily">${users.map(u => {
      const pct = goal ? Math.min(100, u.h / goal * 100) : 0;
      return `<div class="ad-day-row">
        <span class="ad-day-name" title="${escapeHtml(u.poste || '')}">${escapeHtml(u.nom)}<small>${escapeHtml(u.poste || '')}</small></span>
        <span class="ad-day-track"><span class="ad-day-fill ${u.status}" style="width:${pct}%"></span></span>
        <span class="ad-day-h">${adminFmtH(u.h)}${goal ? `<small> / ${adminFmtH(goal)}</small>` : ''}</span>
        <span class="ad-st ${u.status}">${labels[u.status]}</span>
      </div>`;
    }).join('')}</div>`;
  } catch (err) {
    console.error('refreshDailyHours failed', err);
    if (summary) summary.textContent = '';
    box.innerHTML = `<div class="empty" style="color:var(--red);">${escapeHtml(err.message || 'Erreur lors du chargement.')}</div>`;
  }
}

// ── IT: accounts ──
let accounts = [];
let accountRoles = [];
let editingAccountId = null;

const roleOptions = current => [...new Set([current, ...accountRoles].filter(Boolean))]
  .map(r => `<option value="${escapeHtml(r)}"${r === current ? ' selected' : ''}>${escapeHtml(r)}</option>`).join('');

async function refreshAccounts() {
  const box = document.getElementById('accountList');
  if (!box || !serverUrl || !user?.is_it_dev) return;
  try {
    const response = await fetch(`${serverUrl}/api/admin/users?caller=${encodeURIComponent(user.nom)}`);
    if (response.status === 404) throw new Error('Le serveur doit être mis à jour pour gérer les comptes.');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Erreur lors du chargement.');
    accounts = data.users;
    accountRoles = data.roles;
    const newRole = document.getElementById('accountNewRole');
    const picked = newRole.value;
    newRole.innerHTML = '<option value="">Poste</option>' + roleOptions('');
    newRole.value = picked;
    renderAccounts();
  } catch (err) {
    console.error('refreshAccounts failed', err);
    accounts = [];
    box.innerHTML = `<div class="empty" style="color:var(--red);">${escapeHtml(err.message || 'Erreur lors du chargement.')}</div>`;
  }
}

function renderAccounts() {
  const box = document.getElementById('accountList');
  const query = document.getElementById('accountSearch').value.trim().toLowerCase();
  const rows = accounts.filter(a => a.id === editingAccountId || `${a.nom} ${a.poste}`.toLowerCase().includes(query));
  if (!rows.length) {
    box.innerHTML = '<div class="empty">Aucun compte trouvé.</div>';
    return;
  }
  const button = (action, label, kind = 'edit') => `<button type="button" class="action-btn ${kind}" data-account-action="${action}">${label}</button>`;
  box.innerHTML = `<table><thead><tr><th>Nom</th><th>Poste</th><th>Statut</th><th>Activités</th><th>Dernière activité</th><th></th></tr></thead><tbody>${
    rows.map(a => {
      const editing = a.id === editingAccountId;
      const nom = editing
        ? `<input type="text" data-edit-nom maxlength="200" aria-label="Nom" value="${escapeHtml(a.nom)}">`
        : `${escapeHtml(a.nom)}${a.is_self ? ' (vous)' : ''}`;
      const poste = editing && !a.is_self
        ? `<select data-edit-poste aria-label="Poste">${roleOptions(a.poste)}</select>` : escapeHtml(a.poste);
      const actions = editing
        ? button('save', 'Enregistrer') + button('cancel', 'Annuler')
        : button('edit', 'Modifier')
          + (a.is_self ? '' : button('toggle', a.active ? 'Désactiver' : 'Réactiver'))
          + (a.is_self ? '' : button('delete', 'Supprimer', 'delete'));
      return `<tr data-account="${a.id}" class="${a.active ? '' : 'acc-off'}">
        <td>${nom}</td><td>${poste}</td>
        <td><span class="badge ${a.active ? 'termine' : 'bloque'}">${a.active ? 'Actif' : 'Désactivé'}</span></td>
        <td>${a.entries}</td><td>${a.last_date ? escapeHtml(formatDate(a.last_date)) : '—'}</td>
        <td><div class="acc-actions">${actions}</div></td></tr>`;
    }).join('')
  }</tbody></table>`;
}

async function sendAccountChange(method, id, body, success) {
  try {
    const response = await fetch(`${serverUrl}/api/admin/users${id ? `/${id}` : ''}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caller: user.nom, ...body })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'La modification a échoué.');
    if (accounts.find(a => a.id === id)?.is_self && data.nom) {
      await moveMenuToNewName(user.nom, data.nom);
      user = { ...user, nom: data.nom };
      await window.api.saveSettings({ user });
      updateHeaderWhoBox();
    }
    editingAccountId = null;
    showMsg('accountMsg', success, 'ok');
    await refreshAccounts();
    return true;
  } catch (err) {
    showMsg('accountMsg', err.message, 'err');
    return false;
  }
}

document.getElementById('accountList')?.addEventListener('click', async e => {
  const btn = e.target.closest('[data-account-action]');
  if (!btn) return;
  const row = btn.closest('[data-account]');
  const account = accounts.find(a => a.id === Number(row.dataset.account));
  if (!account) return;
  const action = btn.dataset.accountAction;
  if (action === 'edit' || action === 'cancel') {
    editingAccountId = action === 'edit' ? account.id : null;
    renderAccounts();
    document.querySelector('[data-edit-nom]')?.focus();
    return;
  }
  let change;
  if (action === 'save') {
    const nom = row.querySelector('[data-edit-nom]').value.trim();
    const poste = row.querySelector('[data-edit-poste]')?.value || account.poste;
    if (nom !== account.nom && !confirm(`Renommer « ${account.nom} » en « ${nom} » ?\n${account.entries} activité(s) seront mises à jour.`)) return;
    change = ['PATCH', account.id, { nom, poste }, `Compte « ${nom} » modifié.`];
  } else if (action === 'toggle') {
    if (account.active && !confirm(`Désactiver le compte de « ${account.nom} » ?\nCette personne ne pourra plus se connecter. Ses activités sont conservées.`)) return;
    change = ['PATCH', account.id, { active: !account.active }, `Compte « ${account.nom} » ${account.active ? 'désactivé' : 'réactivé'}.`];
  } else {
    if (!confirm(`Supprimer le compte de « ${account.nom} » ?\nCette personne ne pourra plus se connecter.${account.entries ? ` Ses ${account.entries} activité(s) sont conservées.` : ''}`)) return;
    change = ['DELETE', account.id, {}, `Compte « ${account.nom} » supprimé.`];
  }
  btn.disabled = true;
  if (!await sendAccountChange(...change)) btn.disabled = false;
});
document.getElementById('accountAddForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  const nomField = document.getElementById('accountNewName');
  const nom = nomField.value.trim();
  const poste = document.getElementById('accountNewRole').value;
  if (!nom || !poste) {
    showMsg('accountMsg', 'Indiquez le nom et le poste du nouveau compte.', 'err');
    return;
  }
  if (await sendAccountChange('POST', null, { nom, poste }, `Compte « ${nom} » créé.`)) nomField.value = '';
});
document.getElementById('accountSearch')?.addEventListener('input', () => { if (accounts.length) renderAccounts(); });
document.getElementById('refreshAccountsBtn')?.addEventListener('click', refreshAccounts);

// ── IT: who wrote each project name ──
let projectAuthors = [];

async function refreshProjectAuthors() {
  const box = document.getElementById('projectAuthorsList');
  if (!box || !serverUrl || !user?.is_it_dev) return;
  box.innerHTML = `<div class="empty">Chargement…</div>`;
  try {
    const response = await fetch(`${serverUrl}/api/admin/project-authors?caller=${encodeURIComponent(user.nom)}`);
    if (response.status === 404) throw new Error('Le serveur doit être mis à jour pour afficher cette liste.');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Erreur lors du chargement.');
    projectAuthors = data;
    renderProjectAuthors();
  } catch (err) {
    console.error('refreshProjectAuthors failed', err);
    projectAuthors = [];
    box.innerHTML = `<div class="empty" style="color:var(--red);">${escapeHtml(err.message || 'Erreur lors du chargement.')}</div>`;
  }
}

function renderProjectAuthors() {
  const box = document.getElementById('projectAuthorsList');
  const query = document.getElementById('projectAuthorsSearch').value.trim().toLowerCase();
  const rows = projectAuthors.filter(p => `${p.projet} ${p.nom || ''}`.toLowerCase().includes(query));
  if (!rows.length) {
    box.innerHTML = `<div class="empty">Aucun projet trouvé.</div>`;
    return;
  }
  box.innerHTML = `<table><thead><tr><th>Projet</th><th>Écrit par</th><th>Poste</th><th>Date</th><th>Source</th><th>Activités</th></tr></thead><tbody>${
    rows.map(p => `<tr>
      <td>${escapeHtml(p.projet)}</td>
      <td>${escapeHtml(p.nom || 'Inconnu')}</td>
      <td>${escapeHtml(p.poste || '—')}</td>
      <td>${p.date ? escapeHtml(formatDate(p.date)) : '—'}</td>
      <td>${p.exact ? 'Création' : p.nom ? 'Première activité' : '—'}</td>
      <td>${p.count}</td>
    </tr>`).join('')
  }</tbody></table>`;
}
document.getElementById('refreshProjectAuthorsBtn')?.addEventListener('click', refreshProjectAuthors);
document.getElementById('projectAuthorsSearch')?.addEventListener('input', () => { if (projectAuthors.length) renderProjectAuthors(); });

// ── Admin: merge duplicate client/project spellings ──
async function refreshNameDuplicates() {
  const box = document.getElementById('nameDupList');
  if (!box || !serverUrl || !user?.is_it_dev) return;
  box.innerHTML = `<div class="empty">Chargement…</div>`;
  try {
    const response = await fetch(`${serverUrl}/api/admin/name-duplicates?caller=${encodeURIComponent(user.nom)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'fetch failed');
    const rows = [
      ...(data.client || []).map(g => ({ field: 'client', ...g })),
      ...(data.projet || []).map(g => ({ field: 'projet', ...g }))
    ];
    if (!rows.length) {
      box.innerHTML = `<div class="empty">Aucun doublon : chaque client et projet n'a qu'une seule orthographe. ✅</div>`;
      return;
    }
    let html = `<table><thead><tr><th>Type</th><th>Orthographes trouvées</th><th>Garder</th><th></th></tr></thead><tbody>`;
    rows.forEach((g, i) => {
      const found = g.variants
        .map(v => `<span style="white-space:pre;">« ${escapeHtml(v.value)} »</span> <span style="color:var(--muted);">(${v.count})</span>`)
        .join('<br>');
      const options = g.variants
        .map((v, j) => `<option value="${escapeHtml(v.value.trim())}"${j === 0 ? ' selected' : ''}>${escapeHtml(v.value.trim())}</option>`)
        .join('');
      html += `<tr>
        <td>${g.field === 'client' ? 'Client' : 'Projet'}</td>
        <td>${found}</td>
        <td><select data-dup-select="${i}" style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;font-size:13px;background:#fff;">${options}</select></td>
        <td><button class="action-btn edit" data-dup-merge="${i}" type="button">Fusionner</button></td>
      </tr>`;
    });
    html += `</tbody></table>`;
    box.innerHTML = html;

    box.querySelectorAll('[data-dup-merge]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const g = rows[Number(btn.dataset.dupMerge)];
        const canonical = box.querySelector(`[data-dup-select="${btn.dataset.dupMerge}"]`).value;
        const total = g.variants.reduce((s, v) => s + v.count, 0);
        const label = g.field === 'client' ? 'client' : 'projet';
        if (!confirm(`Renommer toutes les orthographes de ce ${label} en « ${canonical} » ?\n${total} activité(s) seront mises à jour.`)) return;
        btn.disabled = true;
        try {
          const r = await fetch(`${serverUrl}/api/admin/name-merge`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ caller: user.nom, field: g.field, canonical })
          });
          const out = await r.json();
          if (!r.ok) throw new Error(out.error || 'Échec');
          showMsg('nameDupMsg', `« ${canonical} » : ${out.updated} activité(s) mises à jour.`, 'ok');
          refreshNameDuplicates();
          loadAutocompleteData();
        } catch (err) {
          btn.disabled = false;
          showMsg('nameDupMsg', err.message || 'Erreur lors de la fusion.', 'err');
        }
      });
    });
  } catch (err) {
    console.error('refreshNameDuplicates failed', err);
    box.innerHTML = `<div class="empty" style="color:var(--red);">${escapeHtml(err.message || 'Erreur lors du chargement.')}</div>`;
  }
}
document.getElementById('refreshNameDupBtn')?.addEventListener('click', refreshNameDuplicates);

function refreshAdminTab() {
  initAdminFilters();
  refreshAdminCharts();
  refreshDailyHours();
  refreshMissedList();
  refreshTeamAdminList();
}

['adminChartDu', 'adminChartAu'].forEach(id => {
  document.getElementById(id)?.addEventListener('change', () => {
    syncAdminPeriodSeg();
    refreshAdminCharts();
  });
});
document.getElementById('adminPeriodSeg')?.addEventListener('click', e => {
  const btn = e.target.closest('[data-period]');
  if (!btn) return;
  setAdminPeriod(btn.dataset.period);
  refreshAdminCharts();
});
document.getElementById('barProjetViewSeg')?.addEventListener('click', e => {
  const btn = e.target.closest('[data-view]');
  if (!btn || btn.classList.contains('on')) return;
  adminBarView = btn.dataset.view;
  adminShowAllGroups = false;
  document.querySelectorAll('#barProjetViewSeg [data-view]').forEach(b => b.classList.toggle('on', b === btn));
  renderAdminBreakdown();
});
document.getElementById('barProjet')?.addEventListener('click', e => {
  if (e.target.closest('[data-more]')) { adminShowAllGroups = true; renderAdminBreakdown(); return; }
  if (e.target.closest('[data-less]')) { adminShowAllGroups = false; renderAdminBreakdown(); return; }
  const row = e.target.closest('[data-group]');
  if (!row) return;
  const open = row.parentElement.classList.toggle('open');
  row.setAttribute('aria-expanded', String(open));
  if (open) adminOpenGroups.add(row.dataset.group); else adminOpenGroups.delete(row.dataset.group);
});
document.getElementById('barCollab')?.addEventListener('click', e => {
  const row = e.target.closest('.ad-member-row');
  if (!row) return;
  const block = row.parentElement;
  const open = block.classList.toggle('open');
  row.setAttribute('aria-expanded', String(open));
  if (open) adminOpenMembers.add(row.dataset.nom); else adminOpenMembers.delete(row.dataset.nom);
});
document.getElementById('adminChartTeamSelector')?.addEventListener('change', () => {
  refreshAdminCharts();
  refreshDailyHours();
});
document.getElementById('dailyHoursDate')?.addEventListener('change', refreshDailyHours);
document.getElementById('refreshDailyHoursBtn')?.addEventListener('click', refreshDailyHours);
document.getElementById('refreshAdminBtn')?.addEventListener('click', refreshAdminTab);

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
    showMsg('adminActionMsg', 'Alerte Teams 14h de test envoyée (si le webhook est configuré).', 'ok');
  } catch (err) {
    showMsg('adminActionMsg', err.message || 'Échec de l\'envoi Teams. Vérifiez ADMIN_ALERT_WEBHOOK_URL.', 'err');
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
    showMsg('adminActionMsg', `Rappel Teams 8h30 envoyé à votre équipe${team}.`, 'ok');
  } catch (err) {
    showMsg('adminActionMsg', err.message || 'Échec du rappel 8h30. Vérifiez le webhook de votre équipe.', 'err');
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
    showMsg('adminActionMsg', data.path ? `Sauvegarde créée : ${data.path}` : 'Sauvegarde effectuée.', 'ok');
  } catch (err) {
    showMsg('adminActionMsg', err.message || 'Échec de la sauvegarde.', 'err');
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

    // Orthographe retenue par le serveur (IVECO, pas iveco)
    await rememberActivity({ projet: saved?.entry?.projet || projet, client: saved?.entry?.client || client, tache });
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
  closeEntryDrawer();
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

  openEntryDrawer(entry);
}

document.getElementById('cancelEditBtn').addEventListener('click', () => {
  resetEntryForm();
  showMsg('saveMsg', '', '');
  document.getElementById('saveMsg').className = 'msg';
});

async function deleteEntry(id) {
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
    resetEntryForm();
    refreshTodayList();
  } catch (err) {
    showMsg('saveMsg', err.message || 'Erreur lors de la validation.', 'err');
  }
}

// Les activités sont affichées dans le calendrier de la semaine (week.js)
function refreshTodayList() {
  return refreshWeek();
}

// Bind Recap filters change listeners
document.getElementById('filDu').addEventListener('change', refreshRecap);
document.getElementById('filAu').addEventListener('change', refreshRecap);

// ─────────────────────────────────────────────────────────────
// Heures prévues vs réalisées par équipe (Super Admin)
// ─────────────────────────────────────────────────────────────
// Horaire journalier net par mois (0 = janvier ... 11 = décembre).
// Ce sont des heures travaillées NET : la pause déjeuner (12h–14h) est déjà exclue.
// Si vos 9h / 8h / 6h30 étaient au contraire des amplitudes brutes, mettez LUNCH_BREAK_H à 2.
const LUNCH_BREAK_H = 0;
console.log('[renderer] heures prévues: patch chargé');
function expectedDailyHours(monthIndex) {
  let h;
  if (monthIndex >= 8) h = 9;            // sept → déc
  else if (monthIndex <= 5) h = 8;       // jan → juin
  else h = 6.5;                          // juillet, août
  return Math.max(0, h - LUNCH_BREAK_H);
}

// Somme des heures prévues (par personne) entre deux dates ISO, week-ends exclus.
function expectedHoursPerPerson(duISO, auISO) {
  const start = new Date(`${duISO}T12:00:00`);
  const end = new Date(`${auISO}T12:00:00`);
  let total = 0;
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const dow = d.getDay();
    if (dow === 0 || dow === 6) continue;
    total += expectedDailyHours(d.getMonth());
  }
  return total;
}

const EXPECTED_TEAMS = [
  { id: 'industrial', label: 'Industriel, Process et Énergie' },
  { id: 'laboratory', label: 'Laboratoire' },
  { id: 'rd', label: 'R&D' },
  { id: 'project', label: 'Projet / Design / Costing' }
];

function isAbsenceEntry(e) {
  const t = String(e.tache || '').trim().toLowerCase();
  return ABSENCE_TASK_ALIASES.some(a => a.toLowerCase() === t);
}

function expectedPeriod(du, au) {
  const now = new Date();
  const cycleYear = now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
  return { from: du || `${cycleYear}-09-01`, to: au || todayISO() };
}

function expectedColor(pct) {
  return pct >= 100 ? '#16a34a' : pct >= 80 ? '#d97706' : '#dc2626';
}

// Remplit la tuile "Heures totales" avec les heures prévues.
// - Utilisateur normal / chef d'équipe : ses propres heures vs prévues (1 personne)
// - Super admin : total de toutes les équipes + détail par équipe dans la tuile
async function refreshTeamExpected(du, au) {
  // Crée les zones dans la tuile si l'ancien index.html est encore utilisé
  const tile = document.getElementById('kpiTotal')?.parentElement;
  if (tile && !document.getElementById('kpiTotalExpected')) {
    const e1 = document.createElement('div');
    e1.id = 'kpiTotalExpected';
    e1.style.cssText = 'margin-top:6px;font-size:12px;color:var(--muted);';
    const e2 = document.createElement('div');
    e2.id = 'kpiTotalTeams';
    e2.style.cssText = 'display:none;margin-top:10px;padding-top:8px;border-top:1px solid var(--border);text-align:left;font-size:12px;';
    tile.appendChild(e1);
    tile.appendChild(e2);
  }
  const expEl = document.getElementById('kpiTotalExpected');
  const teamsEl = document.getElementById('kpiTotalTeams');
  if (!expEl || !teamsEl) return;
  teamsEl.style.display = 'none';
  teamsEl.innerHTML = '';

  const { from, to } = expectedPeriod(du, au);
  if (from > to) { expEl.textContent = ''; return; }
  const perPerson = expectedHoursPerPerson(from, to);

  if (!user?.is_super_admin) {
    const worked = parseFloat(document.getElementById('kpiTotal').textContent) || 0;
    const pct = perPerson > 0 ? (worked / perPerson) * 100 : 0;
    document.getElementById('kpiTotal').innerHTML = `${worked.toFixed(1)}h <span style="font-size:0.5em;font-weight:600;color:var(--muted);">/ ${perPerson.toFixed(1)}h</span>`;
    expEl.innerHTML = ``;
    return;
  }
  if (!serverUrl) return;

  expEl.textContent = 'Calcul…';
  try {
    const caller = encodeURIComponent(user.nom);
    const rows = await Promise.all(EXPECTED_TEAMS.map(async team => {
      const [uRes, eRes] = await Promise.all([
        fetch(`${serverUrl}/api/team/users?caller=${caller}&team=${team.id}`),
        fetch(`${serverUrl}/api/entries?caller=${caller}&team=${team.id}&du=${from}&au=${to}`)
      ]);
      if (!uRes.ok || !eRes.ok) throw new Error('fetch failed');
      const users = ((await uRes.json()).users || []).filter(u => u.active && u.nom !== user.nom);
      const names = new Set(users.map(u => u.nom));
      const list = (await eRes.json()).filter(e => names.has(e.nom) && !isAbsenceEntry(e));
      return {
        label: team.label,
        members: users.length,
        expected: perPerson * users.length,
        worked: realHours(list)
      };
    }));

    const totalWorked = rows.reduce((s, r) => s + r.worked, 0);
    const totalExpected = rows.reduce((s, r) => s + r.expected, 0);
    const totalPct = totalExpected > 0 ? (totalWorked / totalExpected) * 100 : 0;

    document.getElementById('kpiTotal').innerHTML = `${totalWorked.toFixed(1)}h <span style="font-size:0.5em;font-weight:600;color:var(--muted);">/ ${totalExpected.toFixed(1)}h</span>`;
    expEl.innerHTML = ``;

    teamsEl.innerHTML = rows.map(r => {
      const pct = r.expected > 0 ? (r.worked / r.expected) * 100 : 0;
      return `<div style="margin-bottom:6px;">
        <div style="display:flex;justify-content:space-between;gap:8px;">
          <span style="color:var(--navy);font-weight:600;">${escapeHtml(r.label)} <span style="color:var(--muted);font-weight:400;">(${r.members})</span></span>
          <span style="color:${expectedColor(pct)};font-weight:600;">${pct.toFixed(0)}%</span>
        </div>
        <div style="color:var(--muted);">${r.worked.toFixed(1)}h / ${r.expected.toFixed(1)}h</div>
      </div>`;
    }).join('');
    teamsEl.style.display = '';
  } catch (err) {
    console.error('refreshTeamExpected failed', err);
    expEl.textContent = 'Erreur de calcul';
  }
}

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
    const myCollabEntries = workedWith(myEntries);

    // "Mes collaborations": everyone except Super Admin (who logs no activities).
    // Team charts live in the Admin tab (refreshAdminCharts).
    if (user.is_super_admin) {
      cardTlCollab?.classList.add('hidden');
    } else {
      cardTlCollab?.classList.remove('hidden');
      renderCollabDetails('barTlCollab', myCollabEntries);
    }

    // KPIs: always the logged-in user only
    const totalH = realHours(myEntries);
    document.getElementById('kpiTotal').textContent = totalH.toFixed(1) + 'h';
    document.getElementById('kpiCount').textContent = myEntries.length;
    document.getElementById('kpiCollab').textContent = new Set(
      myCollabEntries.flatMap(e => entryCollaboratorNames(e))
    ).size;
    document.getElementById('kpiProj').textContent = new Set(myEntries.map(e => e.projet).filter(Boolean)).size;

    refreshTeamExpected(du, au);

    // Personal charts in the Récapitulatif tab
    renderBars('recapBarProjet', sumBy(myEntries, 'projet'));
    renderBars('recapBarClient', sumBy(myEntries, 'client'));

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
  if (/[";,\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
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
  ].map(csvEscape).join(';'));
  // ';' = default list separator of French Excel, so columns split correctly
  const csv = '\uFEFF' + [header.join(';'), ...rows].join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `resens-recap-${todayISO()}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

document.getElementById('exportExcelBtn')?.addEventListener('click', exportRecapCsv);

// Hours grouped by projet/client. Absences are not project work, so they are left out;
// empty values get a readable label instead of "undefined"/"null".
// Hours actually spent: when activities of one person overlap on a day,
// the shared minutes count once. Untimed entries and absences add their hours as entered.
function realHours(entries) {
  const toMin = v => { const m = /^(\d{1,2}):(\d{2})/.exec(String(v || '')); return m ? +m[1] * 60 + +m[2] : null; };
  const groups = new Map();
  let hours = 0;
  entries.forEach(e => {
    const h = Number(e.heures) || 0;
    const start = toMin(e.start_time);
    if (isAbsenceTask(e.tache) || start === null || h <= 0) { hours += h; return; }
    const key = `${e.nom}|${e.date}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push([start, Math.min(1440, start + Math.round(h * 60))]);
  });
  groups.forEach(spans => {
    spans.sort((a, b) => a[0] - b[0]);
    let [s0, e0] = spans[0];
    for (const [s1, e1] of spans.slice(1)) {
      if (s1 > e0) { hours += (e0 - s0) / 60; s0 = s1; e0 = e1; } else e0 = Math.max(e0, e1);
    }
    hours += (e0 - s0) / 60;
  });
  return hours;
}

function sumBy(entries, key) {
  const emptyLabel = key === 'client' ? 'Sans client' : key === 'projet' ? 'Sans projet' : '—';
  const map = {};
  entries.forEach(e => {
    if (isAbsenceTask(e.tache)) return;
    const label = String(e[key] ?? '').trim() || emptyLabel;
    map[label] = (map[label] || 0) + (Number(e.heures) || 0);
  });
  return Object.entries(map).filter(([, h]) => h > 0).sort((a, b) => b[1] - a[1]);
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

// ─────────────────────────────────────────────────────────────
// Notifications (compte IT Developer) : nouveaux projets / clients
// ─────────────────────────────────────────────────────────────
const NOTIF_POLL_MS = 60000;
let notifTimer = null;
let notifSeenMaxId = null; // plus grand id déjà connu : au-delà = pop-up Windows
let notifItems = [];

function notifTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function startNotifications() {
  stopNotifications();
  const bell = document.getElementById('notifBell');
  bell?.classList.toggle('hidden', !user?.is_it_dev);
  if (!user?.is_it_dev) return;
  refreshNotifications();
  notifTimer = setInterval(() => refreshNotifications(), NOTIF_POLL_MS);
}

function stopNotifications() {
  clearInterval(notifTimer);
  notifTimer = null;
  notifSeenMaxId = null;
  notifItems = [];
  document.getElementById('notifBell')?.classList.add('hidden');
  document.getElementById('notifPanel')?.classList.add('hidden');
}

async function refreshNotifications({ markRead = false } = {}) {
  if (!serverUrl || !user?.is_it_dev) return;
  const owner = user.nom;
  try {
    if (markRead) {
      await fetch(`${serverUrl}/api/notifications/read`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caller: owner })
      });
    }
    const res = await fetch(`${serverUrl}/api/notifications?caller=${encodeURIComponent(owner)}`);
    if (!res.ok) throw new Error('fetch failed');
    const data = await res.json();
    if (user?.nom !== owner) return;
    notifItems = data.notifications || [];

    // Pop-up Windows pour ce qui est arrivé depuis le dernier contrôle (pas au démarrage)
    const maxId = Math.max(0, ...notifItems.map(n => n.id));
    if (notifSeenMaxId !== null) {
      notifItems
        .filter(n => n.id > notifSeenMaxId && !n.is_read)
        .reverse()
        .forEach(n => {
          try {
            const pop = new Notification(n.subject || 'Notification', { body: n.message });
            pop.onclick = () => { window.focus(); openItTab(); };
          } catch (e) { /* notifications système indisponibles */ }
        });
    }
    notifSeenMaxId = Math.max(notifSeenMaxId ?? 0, maxId);

    const count = document.getElementById('notifCount');
    if (count) {
      count.textContent = data.unread > 99 ? '99+' : String(data.unread);
      count.classList.toggle('hidden', !data.unread);
    }
    renderNotifList('notifList', notifItems.slice(0, 15));
    renderNotifList('itNotifList', notifItems, true);
    const sub = document.getElementById('notifPanelSub');
    if (sub) sub.textContent = data.unread ? `${data.unread} non lue(s)` : 'Tout est lu';
  } catch (err) {
    console.warn('refreshNotifications failed', err);
  }
}

function renderNotifList(id, items, asTable = false) {
  const box = document.getElementById(id);
  if (!box) return;
  if (!items.length) {
    box.innerHTML = `<div class="${asTable ? 'empty' : 'notif-empty'}">Aucun nouveau projet ni client pour l'instant.</div>`;
    return;
  }
  if (asTable) {
    box.innerHTML = `<table><thead><tr><th>Date</th><th>Type</th><th>Détail</th><th>Par</th></tr></thead><tbody>${
      items.map(n => `<tr${n.is_read ? '' : ' style="background:#F0F7FB;"'}>
        <td>${escapeHtml(notifTime(n.created_at))}</td>
        <td>${escapeHtml(n.subject || '')}</td>
        <td>${escapeHtml(n.message)}</td>
        <td>${escapeHtml(n.from_nom)}</td>
      </tr>`).join('')
    }</tbody></table>`;
    return;
  }
  box.innerHTML = items.map(n => `<div class="notif-item${n.is_read ? '' : ' unread'}">
    <b>${escapeHtml(n.subject || 'Notification')}</b>${escapeHtml(n.message)}
    <small>${escapeHtml(notifTime(n.created_at))}</small></div>`).join('');
}

function openItTab() {
  document.getElementById('notifPanel')?.classList.add('hidden');
  document.querySelector('.tab[data-tab="it"]')?.click();
}

function toggleNotifPanel() {
  const panel = document.getElementById('notifPanel');
  const bell = document.getElementById('notifBell');
  if (!panel || !bell) return;
  if (!panel.classList.contains('hidden')) {
    panel.classList.add('hidden');
    return;
  }
  const r = bell.getBoundingClientRect();
  panel.classList.remove('hidden');
  panel.style.top = `${r.bottom + 8}px`;
  panel.style.left = `${Math.max(12, Math.min(r.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 12))}px`;
  // Ouvrir le panneau = tout marquer comme lu (la liste garde le surlignage jusqu'au prochain rafraîchissement)
  if (notifItems.some(n => !n.is_read)) {
    fetch(`${serverUrl}/api/notifications/read`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caller: user.nom })
    }).then(() => document.getElementById('notifCount')?.classList.add('hidden')).catch(() => {});
  }
}

document.getElementById('notifBell')?.addEventListener('click', toggleNotifPanel);
document.getElementById('notifOpenItTab')?.addEventListener('click', openItTab);
document.getElementById('refreshNotifBtn')?.addEventListener('click', () => refreshNotifications({ markRead: true }));
document.addEventListener('pointerdown', e => {
  const panel = document.getElementById('notifPanel');
  if (panel && !panel.classList.contains('hidden') && !e.target.closest('#notifPanel, #notifBell')) {
    panel.classList.add('hidden');
  }
});

// Start app
document.addEventListener('DOMContentLoaded', initApp);