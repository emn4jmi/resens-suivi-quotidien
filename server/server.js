require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const { getDb } = require('./db');
const { runMigrations } = require('./migrations');
const { startScheduler, runTeamMissedCheckinAlert, runMorningReminder } = require('./scheduler');
const { postWebhook } = require('./scheduler');
const rolesApi = require('./roles');
const {
  getRoles,
  getTasksForRole,
  getAllTasksByRole,
  reloadRolesData,
  getLabEssaisForRole,
  isLabEssaiTask
} = rolesApi;
const {
  getTeamByAdminRole,
  isTeamAdminRole,
  isSuperAdmin,
  isITDeveloper,
  IT_DEVELOPER_ROLE,
  canViewUser,
  canManageUser,
  publicTeamInfo,
  normalizeRole
} = require('./teams');

const app = express();
const port = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '1mb' })); // Prevent oversized payloads

// Central async error wrapper — avoids repeating try/catch in every route
function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

let db = null;

const ABSENCE_TASK_ALIASES = ['absence', 'abssens', 'absens', 'absences'];
const FORBIDDEN_PROJECT_NAMES = new Set(['caveo', 'resens', 'iveco', 'mercedes', 'stellantis']);

function projectValidationError(projet, client) {
  const projectName = String(projet || '').trim().toLocaleLowerCase();
  const clientName = String(client || '').trim().toLocaleLowerCase();
  if (FORBIDDEN_PROJECT_NAMES.has(projectName)) {
    return 'Ce nom de projet est réservé et ne peut pas être utilisé.';
  }
  if (projectName === clientName) {
    return 'Le nom du projet doit être différent du nom du client.';
  }
  return null;
}

// ── Client / project name normalisation ─────────────────────────────────────
// "IVECO", "iveco", " Iveco  " and "Ivéco" are the same client: they share a key.
// The spelling stored is the one already used most in entries.
const NAME_FIELDS = { client: 'client', projet: 'projet' };
const BIN = 'COLLATE Latin1_General_BIN2'; // case/accent-exact, so SQL Server keeps variants apart

function cleanName(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function nameKey(value) {
  return cleanName(value).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function upperCount(s) {
  return (String(s).match(/\p{Lu}/gu) || []).length;
}

// Map key -> { key, variants: [{ value, count }] } (most used spelling first)
async function spellingGroups(conn, field, { includeProjets = true } = {}) {
  const col = NAME_FIELDS[field];
  if (!col) throw new Error(`Unknown name field: ${field}`);
  const rows = await conn.all(`
    SELECT ${col} ${BIN} AS v, COUNT(*) AS n
    FROM entries
    WHERE ${col} IS NOT NULL AND LTRIM(RTRIM(${col})) <> ''
    GROUP BY ${col} ${BIN}
  `);
  if (col === 'projet' && includeProjets) {
    const known = await conn.all(`SELECT nom ${BIN} AS v FROM projets`);
    known.forEach(p => {
      if (!rows.some(r => r.v === p.v)) rows.push({ v: p.v, n: 0 });
    });
  }
  const groups = new Map();
  rows.forEach(r => {
    const key = nameKey(r.v);
    if (!key) return;
    if (!groups.has(key)) groups.set(key, { key, variants: [] });
    groups.get(key).variants.push({ value: r.v, count: Number(r.n) || 0 });
  });
  groups.forEach(g => g.variants.sort((a, b) =>
    b.count - a.count || upperCount(b.value) - upperCount(a.value) || a.value.localeCompare(b.value)
  ));
  return groups;
}

// The spelling to store for a typed client/project name
async function canonicalName(conn, field, value) {
  const cleaned = cleanName(value);
  if (!cleaned) return cleaned;
  try {
    const group = (await spellingGroups(conn, field)).get(nameKey(cleaned));
    return group ? cleanName(group.variants[0].value) : cleaned;
  } catch (err) {
    console.error(`canonicalName(${field}) failed, keeping typed value:`, err);
    return cleaned;
  }
}

// Has this client/project name (any spelling) ever been used in an activity?
async function isNameInUse(conn, field, value) {
  const groups = await spellingGroups(conn, field, { includeProjets: false });
  return groups.has(nameKey(value));
}

// In-app notification to every active IT Developer (except the author)
async function notifyITDevelopers(fromNom, subject, message) {
  try {
    const devs = await db.all('SELECT nom, poste FROM users WHERE active = 1');
    const now = new Date().toISOString();
    for (const dev of devs.filter(u => isITDeveloper(u.poste) && u.nom !== fromNom)) {
      await db.run(
        'INSERT INTO notifications (from_nom, to_nom, subject, message, created_at, is_read) VALUES (?, ?, ?, ?, ?, 0)',
        [fromNom, dev.nom, subject, message, now]
      );
    }
  } catch (err) {
    console.error('notifyITDevelopers failed:', err);
  }
}

// After a save: tell IT about a project or client used for the first time
async function notifyNewNames(author, { projet, client, isNewProjet, isNewClient }) {
  const who = `${author.nom}${author.poste ? ` (${author.poste})` : ''}`;
  if (isNewProjet) {
    await notifyITDevelopers(author.nom, 'Nouveau projet',
      `${who} a créé le projet « ${projet} »${client ? ` pour le client « ${client} »` : ''}.`);
  }
  if (isNewClient) {
    await notifyITDevelopers(author.nom, 'Nouveau client',
      `${who} a ajouté le client « ${client} »${projet ? ` (projet « ${projet} »)` : ''}.`);
  }
}

async function requireITDeveloper(req, res) {
  const caller = await requireCaller(req, res);
  if (!caller) return null;
  if (!isITDeveloper(caller.poste)) {
    res.status(403).json({ error: 'Accès réservé au compte IT Developer.' });
    return null;
  }
  return caller;
}

// ── Heures réelles : deux activités qui se chevauchent ne comptent qu'une fois ──
function hhmmToMin(v) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// rows: one person's entries for one day ({ tache, start_time, heures })
function realDayHours(rows) {
  let hours = 0;
  const spans = [];
  for (const r of rows) {
    const h = Number(r.heures) || 0;
    const start = hhmmToMin(r.start_time);
    if (isAbsenceTaskName(r.tache) || start === null || h <= 0) { hours += h; continue; }
    spans.push([start, Math.min(1440, start + Math.round(h * 60))]);
  }
  spans.sort((x, y) => x[0] - y[0]);
  let cur = null;
  for (const sp of spans) {
    if (!cur || sp[0] > cur[1]) { if (cur) hours += (cur[1] - cur[0]) / 60; cur = [...sp]; }
    else cur[1] = Math.max(cur[1], sp[1]);
  }
  if (cur) hours += (cur[1] - cur[0]) / 60;
  return hours;
}

function isAbsenceTaskName(tache = '') {
  return ABSENCE_TASK_ALIASES.includes(String(tache || '').trim().toLowerCase());
}

function todayISO() {
  return new Date().toLocaleDateString('en-CA');
}

function normalizeAbsenceDateFin(date, dateFin) {
  const fin = (dateFin && String(dateFin).trim()) || date;
  return fin >= date ? fin : date;
}


async function init() {
  const maxAttempts = Math.max(1, Number(process.env.DB_STARTUP_RETRIES || 20));
  const delayMs = Math.max(500, Number(process.env.DB_STARTUP_RETRY_MS || 3000));
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      db = await getDb();
      try {
        await runMigrations(db);
      } catch (migErr) {
        // e.g. the app's SQL login has no CREATE/ALTER right: keep serving with the existing schema
        console.warn('Database migrations skipped:', migErr.message);
      }
      console.log(`Database connected successfully (attempt ${attempt}).`);
      startScheduler();
      return;
    } catch (err) {
      lastErr = err;
      console.error(`Database connect attempt ${attempt}/${maxAttempts} failed:`, err.message);
      if (attempt < maxAttempts) {
        await new Promise(r => setTimeout(r, delayMs));
      }
    }
  }
  throw lastErr;
}

app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'resens-suivi-quotidien', time: new Date().toISOString() });
});

// Called silently on login — records which app version each user is running
app.post('/api/client-version', async (req, res) => {
  const { nom, version } = req.body;
  if (!nom || !version) return res.status(400).json({ error: 'nom and version required' });
  try {
    const now = new Date().toISOString();
    await db.run(`
      IF EXISTS (SELECT 1 FROM client_versions WHERE nom = ?)
        UPDATE client_versions SET version = ?, last_seen = ? WHERE nom = ?
      ELSE
        INSERT INTO client_versions (nom, version, last_seen) VALUES (?, ?, ?)
    `, [nom, version, now, nom, nom, version, now]);
    res.json({ success: true });
  } catch (err) {
    res.json({ success: false }); // non-critical, never block login
  }
});

// Query from browser: http://192.168.1.60:3000/api/client-versions?caller=YourName
// Shows all active users, their installed version, and when they last logged in
app.get('/api/client-versions', async (req, res) => {
  try {
    const caller = await requireCaller(req, res);
    if (!caller) return;
    if (!isSuperAdmin(caller.poste)) {
      return res.status(403).json({ error: 'Super admin only.' });
    }
    const rows = await db.all(`
      SELECT u.nom, u.poste,
             COALESCE(cv.version, 'Non connecté') AS version,
             cv.last_seen
      FROM users u
      LEFT JOIN client_versions cv ON cv.nom = u.nom
      WHERE u.active = 1 AND u.nom != ?
      ORDER BY CASE WHEN cv.version IS NULL THEN 1 ELSE 0 END, cv.version ASC, u.nom ASC
    `, [caller.nom]);
    res.json(rows);
  } catch (err) {
    console.error('Error getting client versions:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

app.get('/api/roles', (req, res) => {
  try {
    res.json({
      roles: getRoles(),
      tasksByRole: getAllTasksByRole(),
      labEssaiTask: rolesApi.LAB_ESSAI_TASK,
      labEssaiTasks: rolesApi.LAB_ESSAI_TASKS,
      labEssais: rolesApi.LAB_ESSAIS
    });
  } catch (err) {
    console.error('Error loading roles:', err);
    res.status(500).json({ error: 'Impossible de charger les postes / tâches.' });
  }
});

app.get('/api/tasks', (req, res) => {
  try {
    const poste = req.query.poste || '';
    res.json({
      poste,
      tasks: getTasksForRole(poste),
      labEssaiTask: rolesApi.LAB_ESSAI_TASK,
      labEssaiTasks: rolesApi.LAB_ESSAI_TASKS,
      labEssais: getLabEssaisForRole(poste)
    });
  } catch (err) {
    console.error('Error loading tasks:', err);
    res.status(500).json({ error: 'Impossible de charger les tâches.' });
  }
});

app.post('/api/roles/reload', (req, res) => {
  try {
    const data = reloadRolesData();
    res.json({
      success: true,
      roles: data.roles,
      counts: Object.fromEntries(
        Object.entries(data.tasksByRole || {}).map(([k, v]) => [k, v.length])
      )
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/login', async (req, res) => {
  let { nom, poste } = req.body;
  if (!nom || !poste) {
    return res.status(400).json({ error: 'Nom et poste requis.' });
  }

  try {
    let existing = await db.get('SELECT * FROM users WHERE nom = ?', [nom]);
    if (!existing) {
      // Account renamed from the IT tab: installed apps still know the old name
      const renamed = readRenames()[nameKey(nom)];
      // Deleted in the IT tab: installed apps sign in by themselves and would recreate the account
      const deleted = readDeleted();
      if (deleted.includes(nameKey(nom)) || (renamed && deleted.includes(nameKey(renamed)))) {
        return res.status(403).json({ error: 'Ce compte a été supprimé. Contactez le service IT.' });
      }
      if (renamed) {
        existing = await db.get('SELECT * FROM users WHERE nom = ?', [renamed]);
        if (existing) nom = existing.nom;
      }
    }
    // The role of an existing account is managed in the IT tab, not chosen at sign-in
    if (existing) poste = existing.poste;
    const roleAdmin = isTeamAdminRole(poste) ? 1 : 0;
    const roleSuperAdmin = isSuperAdmin(poste) ? 1 : 0;

    if (existing) {
      if (existing.active === 0) {
        return res.status(403).json({ error: 'Compte désactivé. Contactez un administrateur.' });
      }
      await db.run(
        'UPDATE users SET poste = ?, is_admin = ? WHERE nom = ?',
        [poste, roleAdmin, nom]
      );
    } else {
      await db.run(
        'INSERT INTO users (nom, poste, is_admin, active) VALUES (?, ?, ?, 1)',
        [nom, poste, roleAdmin]
      );
    }

    const user = await db.get(
      // Note: is_super_admin DB column is intentionally NOT read here.
      // Super admin status is always derived from the role function isSuperAdmin(poste)
      // to ensure it reflects the current role definitions in teams.js, not stale DB values.
      'SELECT nom, poste, is_admin, active, last_checkin_date FROM users WHERE nom = ?',
      [nom]
    );
    res.json({
      success: true,
      user: {
        nom: user.nom,
        poste: user.poste,
        is_admin: !!user.is_admin,
        is_super_admin: roleSuperAdmin === 1,
        is_it_dev: isITDeveloper(user.poste),
        active: user.active !== 0,
        last_checkin_date: user.last_checkin_date,
        team: publicTeamInfo(user.poste)
      }
    });
  } catch (err) {
    console.error('Error logging in:', err);
    res.status(500).json({ error: 'Erreur interne du serveur.' });
  }
});

app.get('/api/collaborateurs', async (req, res) => {
  try {
    const list = await db.all(
      'SELECT nom, poste, last_checkin_date, is_admin, active FROM users ORDER BY nom ASC'
    );
    res.json(list.map(u => ({
      ...u,
      is_admin: !!u.is_admin,
      active: u.active !== 0
    })));
  } catch (err) {
    console.error('Error getting collaborators:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

async function requireAdmin(req, res) {
  const caller = req.body?.caller || req.query?.caller || req.headers['x-admin-nom'];
  if (!caller) {
    res.status(401).json({ error: 'Identifiant administrateur requis.' });
    return null;
  }
  const admin = await db.get('SELECT nom, poste, is_admin, active FROM users WHERE nom = ?', [caller]);
  if (!admin || !isTeamAdminRole(admin.poste) || admin.active === 0) {
    res.status(403).json({ error: 'Accès administrateur requis.' });
    return null;
  }
  return admin;
}

async function requireCaller(req, res) {
  const callerNom = req.body?.caller || req.query?.caller || req.headers['x-caller-nom'];
  if (!callerNom) {
    res.status(401).json({ error: 'Identifiant utilisateur requis.' });
    return null;
  }
  const caller = await db.get(
    'SELECT nom, poste, is_admin, active FROM users WHERE nom = ?',
    [callerNom]
  );
  if (!caller || caller.active === 0) {
    res.status(403).json({ error: 'Utilisateur non autorisé.' });
    return null;
  }
  return caller;
}

app.patch('/api/collaborateurs/:nom', async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const targetNom = decodeURIComponent(req.params.nom);
    const target = await db.get('SELECT * FROM users WHERE nom = ?', [targetNom]);
    if (!target) {
      return res.status(404).json({ error: 'Collaborateur introuvable.' });
    }
    if (!canManageUser(admin, target)) {
      return res.status(403).json({ error: 'Ce collaborateur ne fait pas partie de votre équipe.' });
    }

    const { active } = req.body;
    const nextActive = active === undefined ? target.active : (active ? 1 : 0);

    await db.run(
      'UPDATE users SET active = ? WHERE nom = ?',
      [nextActive, targetNom]
    );

    const updated = await db.get(
      'SELECT nom, poste, last_checkin_date, is_admin, active FROM users WHERE nom = ?',
      [targetNom]
    );
    res.json({
      success: true,
      user: {
        ...updated,
        is_admin: !!updated.is_admin,
        active: updated.active !== 0
      }
    });
  } catch (err) {
    console.error('Error updating collaborator:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

// Collaborators visible to the caller. TLs see their direct team plus themselves.
app.get('/api/team/users', async (req, res) => {
  try {
    const callerNom = req.query.caller;
    const teamFilter = req.query.team;
    if (!callerNom) return res.status(401).json({ error: 'Identifiant requis.' });
    const caller = await db.get(
      'SELECT nom, poste, is_admin, active, last_checkin_date FROM users WHERE nom = ?',
      [callerNom]
    );
    if (!caller || caller.active === 0) {
      return res.status(403).json({ error: 'Utilisateur non autorisé.' });
    }

    const all = await db.all(
      'SELECT nom, poste, last_checkin_date, is_admin, active FROM users WHERE active IN (0, 1) ORDER BY nom ASC'
    );
    
    let users;
    if (isSuperAdmin(caller.poste) && teamFilter) {
      // Super Admin with team filter
      if (teamFilter === 'all') {
        // Show all users
        users = all.map(target => ({
          ...target,
          is_admin: isTeamAdminRole(target.poste),
          active: target.active !== 0,
          manageable: canManageUser(caller, target)
        }));
      } else {
        // Filter by specific team
        const teamRoles = getTeamRolesByFilter(teamFilter);
        users = all
          .filter(target => teamRoles.includes(target.poste))
          .map(target => ({
            ...target,
            is_admin: isTeamAdminRole(target.poste),
            active: target.active !== 0,
            manageable: canManageUser(caller, target)
          }));
      }
    } else {
      // Regular team admin or no filter
      users = all
        .filter(target => canViewUser(caller, target))
        .map(target => ({
          ...target,
          is_admin: isTeamAdminRole(target.poste),
          active: target.active !== 0,
          manageable: canManageUser(caller, target)
        }));
    }

    res.json({
      team: publicTeamInfo(caller.poste),
      users
    });
  } catch (err) {
    console.error('Error getting scoped team:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

// Helper function to get team roles by filter
function getTeamRolesByFilter(teamFilter) {
  const { TEAM_DEFINITIONS, SUPER_ADMIN_MANAGED_ROLES } = require('./teams');
  
  switch (teamFilter) {
    case 'industrial':
      const industrial = TEAM_DEFINITIONS.find(t => t.id === 'industrial');
      return industrial ? [industrial.adminRole, ...industrial.memberRoles] : [];
    case 'laboratory':
      const lab = TEAM_DEFINITIONS.find(t => t.id === 'laboratory');
      return lab ? [lab.adminRole, ...lab.memberRoles] : [];
    case 'rd':
      const rd = TEAM_DEFINITIONS.find(t => t.id === 'rd');
      return rd ? [rd.adminRole, ...rd.memberRoles] : [];
    case 'project':
      const project = TEAM_DEFINITIONS.find(t => t.id === 'project');
      return project ? [project.adminRole, ...project.memberRoles] : SUPER_ADMIN_MANAGED_ROLES;
    default:
      return [];
  }
}

app.get('/api/projets', async (req, res) => {
  try {
    const groups = await spellingGroups(db, 'projet');
    res.json([...groups.values()].map(g => cleanName(g.variants[0].value)).sort((a, b) => a.localeCompare(b)));
  } catch (err) {
    console.error('Error getting projects:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

app.get('/api/clients', async (req, res) => {
  try {
    const groups = await spellingGroups(db, 'client');
    res.json([...groups.values()].map(g => cleanName(g.variants[0].value)).sort((a, b) => a.localeCompare(b)));
  } catch (err) {
    console.error('Error getting clients:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

// Usual client of each project, from everyone's activities: [{ projet, client }]
// (most used client first, then the most recent one)
app.get('/api/project-clients', async (req, res) => {
  try {
    const rows = await db.all(`
      SELECT projet ${BIN} AS projet, client ${BIN} AS client, tache, COUNT(*) AS n, MAX(date) AS last_date
      FROM entries
      WHERE LTRIM(RTRIM(projet)) <> '' AND LTRIM(RTRIM(client)) <> ''
      GROUP BY projet ${BIN}, client ${BIN}, tache
    `);
    const [projets, clients] = await Promise.all([spellingGroups(db, 'projet'), spellingGroups(db, 'client')]);
    const totals = new Map(); // project key -> Map(client key -> { n, last })
    rows.filter(r => !isAbsenceTaskName(r.tache)).forEach(r => {
      const p = nameKey(r.projet);
      const c = nameKey(r.client);
      if (!p || !c || p === c) return;
      if (!totals.has(p)) totals.set(p, new Map());
      const t = totals.get(p).get(c) || { n: 0, last: '' };
      const date = r.last_date instanceof Date ? r.last_date.toISOString() : String(r.last_date || '');
      t.n += Number(r.n) || 0;
      if (date > t.last) t.last = date;
      totals.get(p).set(c, t);
    });
    const spelling = (groups, key) => cleanName(groups.get(key)?.variants[0].value);
    res.json([...totals].map(([p, byClient]) => {
      const [best] = [...byClient].sort(([, a], [, b]) => b.n - a.n || b.last.localeCompare(a.last))[0];
      return { projet: spelling(projets, p), client: spelling(clients, best) };
    }).filter(r => r.projet && r.client));
  } catch (err) {
    console.error('Error getting project clients:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

app.get('/api/tasks', async (req, res) => {
  try {
    const list = await db.all('SELECT nom, used_count FROM tasks ORDER BY used_count DESC, nom ASC');
    res.json(list.map(t => t.nom));
  } catch (err) {
    console.error('Error getting tasks:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

app.post('/api/projets', async (req, res) => {
  if (!cleanName(req.body?.nom)) {
    return res.status(400).json({ error: 'Nom du projet requis.' });
  }

  try {
    const nom = await canonicalName(db, 'projet', req.body.nom);
    await db.run(`
      IF NOT EXISTS (SELECT 1 FROM projets WHERE nom = ?)
        INSERT INTO projets (nom) VALUES (?)
    `, [nom, nom]);
    res.json({ success: true });
  } catch (err) {
    console.error('Error adding project:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

// ── In-app notifications (new projects / clients for IT) ─────────────────────
app.get('/api/notifications', async (req, res) => {
  try {
    const caller = await requireCaller(req, res);
    if (!caller) return;
    const list = await db.all(
      `SELECT TOP 50 id, from_nom, subject, message, created_at, is_read
       FROM notifications WHERE to_nom = ? ORDER BY id DESC`,
      [caller.nom]
    );
    const unread = await db.get(
      'SELECT COUNT(*) AS n FROM notifications WHERE to_nom = ? AND is_read = 0',
      [caller.nom]
    );
    res.json({
      unread: Number(unread?.n) || 0,
      notifications: list.map(n => ({ ...n, is_read: !!n.is_read }))
    });
  } catch (err) {
    console.error('Error listing notifications:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

// Marks all of the caller's notifications as read
app.post('/api/notifications/read', async (req, res) => {
  try {
    const caller = await requireCaller(req, res);
    if (!caller) return;
    await db.run('UPDATE notifications SET is_read = 1 WHERE to_nom = ? AND is_read = 0', [caller.nom]);
    res.json({ success: true });
  } catch (err) {
    console.error('Error marking notifications read:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

// Who wrote each project name (IT Developer), newest first:
// [{ projet, nom, poste, date, exact, count }]
// exact = author recorded in the "Nouveau projet" notification; otherwise it is
// the person who entered the first activity on the project.
app.get('/api/admin/project-authors', async (req, res) => {
  try {
    const admin = await requireITDeveloper(req, res);
    if (!admin) return;
    const groups = await spellingGroups(db, 'projet');
    const entries = await db.all(`
      SELECT id, projet, nom, poste, tache, date FROM entries WHERE projet IS NOT NULL
    `);
    const notices = await db.all(
      'SELECT from_nom, message, created_at FROM notifications WHERE subject = ? ORDER BY id',
      ['Nouveau projet']
    ).catch(err => {
      // The table is missing where migrations could not run: fall back to first activities
      console.warn('project-authors: notifications unavailable:', err.message);
      return [];
    });
    const users = await db.all('SELECT nom, poste FROM users');
    const posteOf = new Map(users.map(u => [u.nom, u.poste]));

    // Entry ids start with their creation time (ms); the activity date can be backdated
    const enteredOn = e => {
      const ms = /^(\d{13})-/.exec(e.id)?.[1];
      return ms ? new Date(Number(ms)).toISOString() : String(e.date || '');
    };
    const firstUse = new Map();
    entries.filter(e => !isAbsenceTaskName(e.tache)).forEach(e => {
      const key = nameKey(e.projet);
      const at = enteredOn(e);
      if (!firstUse.has(key) || at < firstUse.get(key).at) firstUse.set(key, { ...e, at });
    });
    const created = new Map();
    notices.forEach(n => {
      const key = nameKey(/a créé le projet « (.+?) »/.exec(n.message)?.[1]);
      if (key && !created.has(key)) created.set(key, n);
    });

    const list = [...groups.values()]
      .filter(g => !isAbsenceTaskName(g.key))
      .map(g => {
        const c = created.get(g.key);
        const f = firstUse.get(g.key);
        const nom = c?.from_nom || f?.nom || null;
        return {
          projet: cleanName(g.variants[0].value),
          nom,
          poste: posteOf.get(nom) || (c ? null : f?.poste) || null,
          date: (c?.created_at || f?.at || '').slice(0, 10) || null,
          exact: !!c,
          count: g.variants.reduce((s, v) => s + v.count, 0)
        };
      });
    list.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.projet.localeCompare(b.projet));
    res.json(list);
  } catch (err) {
    console.error('Error listing project authors:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

// ── Account management (IT Developer) ───────────────────────────────────────
// Old name -> current name, so an app still signed in under the old name finds its account
const RENAMES_PATH = path.join(__dirname, 'data', 'user-renames.json');

// Name keys of deleted accounts: they cannot sign up again until IT adds them back
const DELETED_PATH = path.join(__dirname, 'data', 'user-deleted.json');

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`${path.basename(file)} unreadable:`, err.message);
    return fallback;
  }
}

const readRenames = () => readJson(RENAMES_PATH, {});
const writeRenames = renames => fs.writeFileSync(RENAMES_PATH, JSON.stringify(renames, null, 2));
const readDeleted = () => readJson(DELETED_PATH, []);

function setDeleted(nom, deleted) {
  const others = readDeleted().filter(k => k !== nameKey(nom));
  fs.writeFileSync(DELETED_PATH, JSON.stringify(deleted ? [...others, nameKey(nom)] : others, null, 2));
}

function validUserFields({ nom, poste }) {
  if (!nom || !poste) return 'Nom et poste requis.';
  if (nom.length > 200 || poste.length > 200) return 'Nom ou poste trop long.';
  return null;
}

app.get('/api/admin/users', async (req, res) => {
  try {
    const admin = await requireITDeveloper(req, res);
    if (!admin) return;
    const users = await db.all(`
      SELECT u.id, u.nom, u.poste, u.active, COALESCE(e.n, 0) AS entries, e.last_date
      FROM users u
      LEFT JOIN (SELECT nom, COUNT(*) AS n, MAX(date) AS last_date FROM entries GROUP BY nom) e ON e.nom = u.nom
      ORDER BY u.active DESC, u.nom ASC
    `);
    res.json({
      roles: getRoles(),
      users: users.map(u => ({ ...u, active: u.active !== 0, is_self: u.nom === admin.nom }))
    });
  } catch (err) {
    console.error('Error listing accounts:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

app.post('/api/admin/users', async (req, res) => {
  try {
    const admin = await requireITDeveloper(req, res);
    if (!admin) return;
    const nom = cleanName(req.body.nom);
    const poste = cleanName(req.body.poste);
    const invalid = validUserFields({ nom, poste });
    if (invalid) return res.status(400).json({ error: invalid });
    if (await db.get('SELECT id FROM users WHERE nom = ?', [nom])) {
      return res.status(409).json({ error: 'Un compte existe déjà avec ce nom.' });
    }
    await db.run('INSERT INTO users (nom, poste, is_admin, active) VALUES (?, ?, ?, 1)',
      [nom, poste, isTeamAdminRole(poste) ? 1 : 0]);
    setDeleted(nom, false);
    console.log(`[accounts] ${admin.nom}: created "${nom}" (${poste})`);
    res.json({ success: true });
  } catch (err) {
    console.error('Error creating account:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

// PATCH { caller, nom?, poste?, active? }. Renaming also renames the person's activities.
app.patch('/api/admin/users/:id', async (req, res) => {
  try {
    const admin = await requireITDeveloper(req, res);
    if (!admin) return;
    const target = await db.get('SELECT id, nom, poste, active FROM users WHERE id = ?', [Number(req.params.id) || 0]);
    if (!target) return res.status(404).json({ error: 'Compte introuvable.' });

    const nom = req.body.nom === undefined ? target.nom : cleanName(req.body.nom);
    const poste = req.body.poste === undefined ? target.poste : cleanName(req.body.poste);
    const active = req.body.active === undefined ? target.active : (req.body.active ? 1 : 0);
    const invalid = validUserFields({ nom, poste });
    if (invalid) return res.status(400).json({ error: invalid });
    if (target.nom === admin.nom && (poste !== target.poste || active !== target.active)) {
      return res.status(400).json({ error: 'Vous ne pouvez pas changer votre propre poste ni désactiver votre compte.' });
    }
    if (await db.get('SELECT id FROM users WHERE nom = ? AND id <> ?', [nom, target.id])) {
      return res.status(409).json({ error: 'Un compte existe déjà avec ce nom.' });
    }

    await db.transaction(async tx => {
      await tx.run('UPDATE users SET nom = ?, poste = ?, is_admin = ?, active = ? WHERE id = ?',
        [nom, poste, isTeamAdminRole(poste) ? 1 : 0, active, target.id]);
      if (nom === target.nom) return;
      await tx.run('UPDATE entries SET nom = ? WHERE nom = ?', [nom, target.nom]);
      // Some of these tables do not exist on every server
      for (const [table, col] of [['notifications', 'from_nom'], ['notifications', 'to_nom'],
        ['chat_messages', 'from_nom'], ['chat_messages', 'to_nom']]) {
        const found = await tx.get('SELECT COL_LENGTH(?, ?) AS len', [`dbo.${table}`, col]);
        if (found?.len) await tx.run(`UPDATE ${table} SET ${col} = ? WHERE ${col} = ?`, [nom, target.nom]);
      }
      const versions = await tx.get("SELECT COL_LENGTH('dbo.client_versions', 'nom') AS len");
      if (versions?.len) await tx.run('DELETE FROM client_versions WHERE nom = ?', [target.nom]); // sent again at next sign-in
      // Inside the transaction: if this file cannot be written, nothing is renamed
      const renames = readRenames();
      Object.keys(renames).forEach(k => { if (renames[k] === target.nom) renames[k] = nom; });
      renames[nameKey(target.nom)] = nom;
      delete renames[nameKey(nom)];
      writeRenames(renames);
      setDeleted(nom, false);
    });
    console.log(`[accounts] ${admin.nom}: "${target.nom}" (${target.poste}, active=${target.active}) -> "${nom}" (${poste}, active=${active})`);
    res.json({ success: true, nom });
  } catch (err) {
    console.error('Error updating account:', err);
    res.status(500).json({ error: 'Erreur lors de la modification du compte.' });
  }
});

// Removes the account only. Its activities stay, so no recorded hours are lost
app.delete('/api/admin/users/:id', async (req, res) => {
  try {
    const admin = await requireITDeveloper(req, res);
    if (!admin) return;
    const target = await db.get('SELECT id, nom, poste FROM users WHERE id = ?', [Number(req.params.id) || 0]);
    if (!target) return res.status(404).json({ error: 'Compte introuvable.' });
    if (target.nom === admin.nom) return res.status(400).json({ error: 'Vous ne pouvez pas supprimer votre propre compte.' });
    await db.transaction(async tx => {
      await tx.run('DELETE FROM users WHERE id = ?', [target.id]);
      setDeleted(target.nom, true); // if this file cannot be written, nothing is deleted
    });
    console.log(`[accounts] ${admin.nom}: deleted "${target.nom}" (${target.poste})`);
    res.json({ success: true });
  } catch (err) {
    console.error('Error deleting account:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

// ── One-time cleanup of client/project spellings (IT Developer) ─────────────
// GET: groups of spellings that are the same name (case / accents / spaces)
app.get('/api/admin/name-duplicates', async (req, res) => {
  try {
    const admin = await requireITDeveloper(req, res);
    if (!admin) return;
    const result = {};
    for (const field of Object.keys(NAME_FIELDS)) {
      const groups = await spellingGroups(db, field);
      result[field] = [...groups.values()]
        .filter(g => g.variants.length > 1)
        .sort((a, b) => a.key.localeCompare(b.key));
    }
    res.json(result);
  } catch (err) {
    console.error('Error listing name duplicates:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

// POST { caller, field: 'client'|'projet', canonical }:
// rewrites every spelling of that name to `canonical`. Only spellings with the same
// key are touched, so two different clients can never be merged by mistake.
app.post('/api/admin/name-merge', async (req, res) => {
  try {
    const admin = await requireITDeveloper(req, res);
    if (!admin) return;
    const field = req.body?.field;
    const col = NAME_FIELDS[field];
    const canonical = cleanName(req.body?.canonical);
    if (!col || !canonical) {
      return res.status(400).json({ error: 'Champ ou nom manquant.' });
    }
    const group = (await spellingGroups(db, field)).get(nameKey(canonical));
    if (!group) {
      return res.status(404).json({ error: 'Aucune orthographe correspondante trouvée.' });
    }

    let updated = 0;
    await db.transaction(async tx => {
      for (const v of group.variants) {
        const r = await tx.run(
          `UPDATE entries SET ${col} = ? WHERE ${col} ${BIN} = ? ${BIN}`,
          [canonical, v.value]
        );
        updated += r.changes;
      }
      if (col === 'projet') {
        for (const v of group.variants) {
          await tx.run(`DELETE FROM projets WHERE nom ${BIN} = ? ${BIN}`, [v.value]);
        }
        await tx.run(`
          IF NOT EXISTS (SELECT 1 FROM projets WHERE nom = ?)
            INSERT INTO projets (nom) VALUES (?)
        `, [canonical, canonical]);
      }
    });
    console.log(`[name-merge] ${admin.nom}: ${field} -> "${canonical}" (${group.variants.map(v => v.value).join(' | ')}), ${updated} rows`);
    res.json({ success: true, field, canonical, updated, merged: group.variants.map(v => v.value) });
  } catch (err) {
    console.error('Error merging names:', err);
    res.status(500).json({ error: 'Erreur lors de la fusion.' });
  }
});

app.post('/api/entries', async (req, res) => {
  const {
    id, date, nom, poste, tache, heures,
    start_time, end_time, collaborator, essai, statut, desc, date_fin
  } = req.body;
  // Store the existing spelling of this client/project (IVECO, not iveco)
  const clientName = await canonicalName(db, 'client', typeof req.body.client === 'string' ? req.body.client : '');
  const projet = await canonicalName(db, 'projet', req.body.projet);
  const essaiName = typeof essai === 'string' ? essai.trim() : '';
  const isAbsence = isAbsenceTaskName(tache);
  const dateFin = isAbsence ? normalizeAbsenceDateFin(date, date_fin) : null;
  if (!date || !nom || !poste || !tache || !projet || !clientName || heures === undefined) {
    return res.status(400).json({ error: 'Champs obligatoires manquants.' });
  }
  if (!isAbsence) {
    const validationError = projectValidationError(projet, clientName);
    if (validationError) return res.status(400).json({ error: validationError });
  }
  if (isLabEssaiTask(tache) && !essaiName) {
    return res.status(400).json({ error: 'Sélectionnez le type d\'essai laboratoire.' });
  }
  if (isLabEssaiTask(tache)) {
    const allowed = getLabEssaisForRole(poste);
    if (!allowed.includes(essaiName)) {
      return res.status(400).json({ error: 'Type d\'essai laboratoire non autorisé pour ce poste.' });
    }
  }

  const entryId = id || (Date.now() + '-' + Math.random().toString(36).slice(2, 7));

  try {
    // Checked before the insert: is this the first activity using this project / client?
    const isNewProjet = !isAbsence && !(await isNameInUse(db, 'projet', projet));
    const isNewClient = !isAbsence && !(await isNameInUse(db, 'client', clientName));
    const creator = await db.get(
      'SELECT nom, poste, active, last_checkin_date FROM users WHERE nom = ?',
      [nom]
    );
    if (!creator || creator.active === 0) {
      return res.status(403).json({ error: 'Utilisateur non autorisé.' });
    }

    let partner = null;
    let partners = [];
    const rawCollaborators = req.body.collaborators ?? collaborator;
    let partnerNames = [];
    if (Array.isArray(rawCollaborators)) {
      partnerNames = rawCollaborators;
    } else if (typeof rawCollaborators === 'string' && rawCollaborators.trim()) {
      partnerNames = [rawCollaborators.trim()];
    }
    partnerNames = [...new Set(
      partnerNames
        .map(name => String(name || '').trim())
        .filter(name => name && name !== nom)
    )];

    if (partnerNames.length) {
      for (const partnerName of partnerNames) {
        const found = await db.get(
          'SELECT nom, poste, active, last_checkin_date FROM users WHERE nom = ?',
          [partnerName]
        );
        if (!found || found.active === 0) {
          return res.status(400).json({ error: `Collaborateur introuvable ou inactif : ${partnerName}` });
        }
        
        // Check if the collaborator has an absence on the task date
        const absenceCheck = await db.get(
          `SELECT id FROM entries 
           WHERE nom = ? 
           AND LOWER(LTRIM(RTRIM(tache))) IN ('absence', 'abssens', 'absens', 'absences')
           AND date <= ?
           AND COALESCE(date_fin, date) >= ?`,
          [partnerName, date, date]
        );
        if (absenceCheck) {
          return res.status(400).json({ error: `${partnerName} est marqué(e) absent(e) pour cette date.` });
        }
        
        partners.push(found);
      }
      partner = partners[0] || null;
    }

    const collaborationId = partners.length
      ? `collab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      : null;
    const participants = [
      { nom: creator.nom, poste: creator.poste, id: entryId },
      ...partners.map(p => ({
        nom: p.nom,
        poste: p.poste,
        id: `${entryId}-${Math.random().toString(36).slice(2, 7)}`
      }))
    ];

    const today = todayISO();
    const checkinDate = (!isAbsence || (date <= today && dateFin >= today))
      ? (isAbsence ? today : date)
      : null;

    await db.transaction(async tx => {
      for (const participant of participants) {
        await tx.run(`
          INSERT INTO entries (
            id, date, date_fin, nom, poste, tache, projet, client, heures,
            start_time, end_time, collaboration_id, essai, statut, [desc]
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
          participant.id, date, dateFin, participant.nom, participant.poste, tache, projet,
          clientName, heures, start_time || null, end_time || null,
          collaborationId, essaiName || null, statut, desc || ''
        ]);
        if (checkinDate) {
          await tx.run(
            `UPDATE users
             SET last_checkin_date = CASE
               WHEN last_checkin_date IS NULL OR last_checkin_date < ? THEN ?
               ELSE last_checkin_date
             END
             WHERE nom = ?`,
            [checkinDate, checkinDate, participant.nom]
          );
        }
      }
      await tx.run(`
        IF NOT EXISTS (SELECT 1 FROM projets WHERE nom = ?)
          INSERT INTO projets (nom) VALUES (?)
      `, [projet, projet]);
      // Save custom task to autocomplete list (upsert: increment count if exists)
      if (!isAbsence) {
        await tx.run(`
          IF EXISTS (SELECT 1 FROM tasks WHERE nom = ?)
            UPDATE tasks SET used_count = used_count + 1, last_used = ? WHERE nom = ?
          ELSE
            INSERT INTO tasks (nom, used_count, last_used) VALUES (?, 1, ?)
        `, [tache, new Date().toISOString(), tache, tache, new Date().toISOString()]);
      }
    });

    // Update streak after saving entry
    await updateUserStreak(creator.nom, date);
    notifyNewNames(creator, { projet, client: clientName, isNewProjet, isNewClient });

    res.json({
      success: true,
      entry: {
        id: entryId, date, date_fin: dateFin, nom: creator.nom, poste: creator.poste, tache, projet,
        client: clientName, heures, start_time: start_time || null,
        end_time: end_time || null, collaboration_id: collaborationId,
        essai: essaiName || null, statut, desc
      },
      collaborator: partner ? { nom: partner.nom, poste: partner.poste } : null,
      collaborators: partners.map(p => ({ nom: p.nom, poste: p.poste }))
    });
  } catch (err) {
    console.error('Error inserting entry:', err);
    res.status(500).json({ error: 'Erreur lors de l\'enregistrement de l\'activité.' });
  }
});

// Special endpoint for checking collaborator availability (bypasses team restrictions)
app.get('/api/entries/availability', async (req, res) => {
  const { nom, date } = req.query;
  
  const caller = await requireCaller(req, res);
  if (!caller) return;
  
  if (!nom || !date) {
    return res.status(400).json({ error: 'Missing nom or date parameter' });
  }

  // Validate that the requested person is an active user
  try {
    const targetUser = await db.get(
      'SELECT nom, active FROM users WHERE nom = ?',
      [nom]
    );
    if (!targetUser || targetUser.active === 0) {
      return res.status(404).json({ error: `Utilisateur introuvable ou inactif : ${nom}` });
    }
  } catch (err) {
    console.error('Error validating user for availability check:', err);
    return res.status(500).json({ error: 'Database error' });
  }
  
  // Query entries for the specific person on the specific date
  // This bypasses team restrictions for collaboration availability checking
  const query = `
    SELECT * FROM entries 
    WHERE nom = ? 
    AND (
      date = ?
      OR (
        LOWER(LTRIM(RTRIM(tache))) IN ('absence', 'abssens', 'absens', 'absences')
        AND date <= ?
        AND COALESCE(date_fin, date) >= ?
      )
    )
    ORDER BY date DESC, id DESC
  `;
  
  try {
    const list = await db.all(query, [nom, date, date, date]);
    
    // Include collaboration information
    const collaborationIds = [...new Set(
      list.map(entry => entry.collaboration_id).filter(Boolean)
    )];
    let collaborationMembers = [];
    if (collaborationIds.length) {
      collaborationMembers = await db.all(
        `SELECT collaboration_id, nom, poste
         FROM entries
         WHERE collaboration_id IN (${collaborationIds.map(() => '?').join(', ')})`,
        collaborationIds
      );
    }
    
    const enriched = list.map(entry => {
      if (!entry.collaboration_id) return { ...entry, collaborators: [] };
      const members = collaborationMembers
        .filter(m => m.collaboration_id === entry.collaboration_id && m.nom !== entry.nom)
        .map(m => ({ nom: m.nom, poste: m.poste }));
      return { ...entry, collaborators: members };
    });
    
    res.json(enriched);
  } catch (err) {
    console.error('Error fetching availability:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.get('/api/entries', async (req, res) => {
  const { du, au, nom, poste, team } = req.query;
  let query = 'SELECT * FROM entries WHERE 1=1';
  const params = [];

  const caller = await requireCaller(req, res);
  if (!caller) return;
  
  // Handle team filtering for Super Admin
  if (isSuperAdmin(caller.poste) && team && team !== 'all') {
    const teamRoles = getTeamRolesByFilter(team);
    if (teamRoles.length > 0) {
      query += ` AND poste IN (${teamRoles.map(() => '?').join(', ')}) AND nom != ?`;
      params.push(...teamRoles, caller.nom); // Exclude Super Admin
    }
  } else if (isSuperAdmin(caller.poste) && (!team || team === 'all')) {
    // Super Admin sees all entries except their own
    query += ' AND nom != ?';
    params.push(caller.nom);
  } else {
    // Regular user/admin - existing logic
    const userTeam = getTeamByAdminRole(caller.poste);
    if (userTeam) {
      const roles = [userTeam.adminRole, ...userTeam.memberRoles];
      query += ` AND (nom = ? OR poste IN (${roles.map(() => '?').join(', ')}))`;
      params.push(caller.nom, ...roles);
    } else {
      query += ' AND nom = ?';
      params.push(caller.nom);
    }
  }

  if (du && au && du === au) {
    // Jour précis : activités du jour + absences qui couvrent ce jour + absences futures planifiées
    query += ` AND (
      date = ?
      OR (
        LOWER(LTRIM(RTRIM(tache))) IN ('absence', 'abssens', 'absens', 'absences')
        AND date <= ?
        AND COALESCE(date_fin, date) >= ?
      )
      OR (
        LOWER(LTRIM(RTRIM(tache))) IN ('absence', 'abssens', 'absens', 'absences')
        AND date > ?
      )
    )`;
    params.push(du, du, du, du);
  } else {
    if (du) {
      query += ' AND COALESCE(date_fin, date) >= ?';
      params.push(du);
    }
    if (au) {
      query += ' AND date <= ?';
      params.push(au);
    }
  }
  if (nom) {
    query += ' AND nom = ?';
    params.push(nom);
  }
  if (poste) {
    query += ' AND poste = ?';
    params.push(poste);
  }

  query += ' ORDER BY date DESC, id DESC';

  try {
    const list = await db.all(query, params);
    const collaborationIds = [...new Set(
      list.map(entry => entry.collaboration_id).filter(Boolean)
    )];
    let collaborationMembers = [];
    if (collaborationIds.length) {
      collaborationMembers = await db.all(
        `SELECT collaboration_id, nom, poste
         FROM entries
         WHERE collaboration_id IN (${collaborationIds.map(() => '?').join(', ')})`,
        collaborationIds
      );
    }

    const enriched = list.map(entry => {
      const partners = collaborationMembers.filter(member =>
        member.collaboration_id === entry.collaboration_id && member.nom !== entry.nom
      );
      // Deduplicate by name (same person may appear once per collab)
      const unique = [];
      const seen = new Set();
      for (const p of partners) {
        if (seen.has(p.nom)) continue;
        seen.add(p.nom);
        unique.push({ nom: p.nom, poste: p.poste });
      }
      return {
        ...entry,
        collaborators: unique,
        collaborator_nom: unique.map(p => p.nom).join(', ') || null,
        collaborator_poste: unique.map(p => p.poste).join(', ') || null
      };
    });
    res.json(enriched);
  } catch (err) {
    console.error('Error getting entries:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

app.put('/api/entries/:id', async (req, res) => {
  const { id } = req.params;
  const { date, tache, heures, start_time, end_time, essai, statut, desc, nom, date_fin } = req.body;
  const clientName = await canonicalName(db, 'client', typeof req.body.client === 'string' ? req.body.client : '');
  const projet = await canonicalName(db, 'projet', req.body.projet);
  const essaiName = typeof essai === 'string' ? essai.trim() : '';
  const isAbsence = isAbsenceTaskName(tache);
  const dateFin = isAbsence ? normalizeAbsenceDateFin(date, date_fin) : null;

  if (!date || !tache || !projet || !clientName || heures === undefined) {
    return res.status(400).json({ error: 'Champs obligatoires manquants.' });
  }
  if (isLabEssaiTask(tache) && !essaiName) {
    return res.status(400).json({ error: 'Sélectionnez le type d\'essai laboratoire.' });
  }

  try {
    const existing = await db.get('SELECT * FROM entries WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: 'Activité introuvable.' });
    }

    // Only check the project/client rules when they change, so older entries
    // (e.g. project "RESENS") can still be moved in the calendar
    const namesChanged = nameKey(existing.projet) !== nameKey(projet) || nameKey(existing.client) !== nameKey(clientName);
    if (!isAbsence && namesChanged) {
      const validationError = projectValidationError(projet, clientName);
      if (validationError) return res.status(400).json({ error: validationError });
    }

    if (nom && existing.nom !== nom) {
      return res.status(403).json({ error: 'Modification non autorisée.' });
    }

    if (isLabEssaiTask(tache)) {
      const allowed = getLabEssaisForRole(existing.poste);
      if (!allowed.includes(essaiName)) {
        return res.status(400).json({ error: 'Type d\'essai laboratoire non autorisé pour ce poste.' });
      }
    }

    const updateByCollaboration = !!existing.collaboration_id;
    const isNewProjet = !isAbsence && !(await isNameInUse(db, 'projet', projet));
    const isNewClient = !isAbsence && !(await isNameInUse(db, 'client', clientName));

    await db.run(`
      UPDATE entries
      SET date = ?, date_fin = ?, tache = ?, projet = ?, client = ?, heures = ?, start_time = ?, end_time = ?, essai = ?, statut = ?, [desc] = ?
      WHERE ${updateByCollaboration ? 'collaboration_id = ?' : 'id = ?'}
    `, [
      date, dateFin, tache, projet, clientName, heures,
      start_time || null, end_time || null,
      essaiName || null, statut || existing.statut, desc || '',
      updateByCollaboration ? existing.collaboration_id : id
    ]);

    if (projet) {
      await db.run(`
        IF NOT EXISTS (SELECT 1 FROM projets WHERE nom = ?)
          INSERT INTO projets (nom) VALUES (?)
      `, [projet, projet]);
    }

    const updated = await db.get('SELECT * FROM entries WHERE id = ?', [id]);
    notifyNewNames(existing, { projet, client: clientName, isNewProjet, isNewClient });
    res.json({ success: true, entry: updated });
  } catch (err) {
    console.error('Error updating entry:', err);
    res.status(500).json({ error: 'Erreur lors de la modification.' });
  }
});

app.delete('/api/entries/:id', async (req, res) => {
  const { id } = req.params;
  const nom = req.query.nom || req.body?.nom;

  try {
    const existing = await db.get('SELECT * FROM entries WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: 'Activité introuvable.' });
    }

    if (nom && existing.nom !== nom) {
      return res.status(403).json({ error: 'Suppression non autorisée.' });
    }

    await db.run('DELETE FROM entries WHERE id = ?', [id]);
    res.json({ success: true, id });
  } catch (err) {
    console.error('Error deleting entry:', err);
    res.status(500).json({ error: 'Erreur lors de la suppression.' });
  }
});

app.get('/api/check-today', async (req, res) => {
  const { nom, date } = req.query;
  if (!nom) {
    return res.status(400).json({ error: 'Nom requis.' });
  }

  const checkDate = date || todayISO();

  try {
    const row = await db.get(
      `SELECT COUNT(*) as count FROM entries
       WHERE nom = ?
         AND (
           date = ?
           OR (
             LOWER(LTRIM(RTRIM(tache))) IN ('absence', 'abssens', 'absens', 'absences')
             AND date <= ?
             AND COALESCE(date_fin, date) >= ?
           )
         )`,
      [nom, checkDate, checkDate, checkDate]
    );
    res.json({ hasEntries: row.count > 0, count: row.count });
  } catch (err) {
    console.error('Error checking check-in status:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

app.get('/api/missed-today', async (req, res) => {
  const checkDate = req.query.date || todayISO();
  const teamFilter = req.query.team;
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    
    let missing;
    if (isSuperAdmin(admin.poste) && teamFilter && teamFilter !== 'all') {
      // Super Admin with team filter
      const teamRoles = getTeamRolesByFilter(teamFilter);
      if (teamRoles.length > 0) {
        const placeholders = teamRoles.map(() => '?').join(', ');
        const rows = await db.all(`
          SELECT nom, poste, last_checkin_date FROM users
          WHERE active = 1
            AND poste IN (${placeholders})
            AND nom != ?
            AND nom NOT IN (
              SELECT DISTINCT nom FROM entries
              WHERE date = ?
                 OR (
                   LOWER(LTRIM(RTRIM(tache))) IN ('absence', 'abssens', 'absens', 'absences')
                   AND date <= ?
                   AND COALESCE(date_fin, date) >= ?
                 )
            )
          ORDER BY nom ASC
        `, [...teamRoles, admin.nom, checkDate, checkDate, checkDate]);
        missing = rows;
      } else {
        missing = [];
      }
    } else if (isSuperAdmin(admin.poste) && (!teamFilter || teamFilter === 'all')) {
      // Super Admin - all teams (excluding Super Admin themselves)
      const rows = await db.all(`
        SELECT nom, poste, last_checkin_date FROM users
        WHERE active = 1
          AND nom != ?
          AND nom NOT IN (
            SELECT DISTINCT nom FROM entries
            WHERE date = ?
               OR (
                 LOWER(LTRIM(RTRIM(tache))) IN ('absence', 'abssens', 'absens', 'absences')
                 AND date <= ?
                 AND COALESCE(date_fin, date) >= ?
               )
          )
        ORDER BY nom ASC
      `, [admin.nom, checkDate, checkDate, checkDate]);
      missing = rows;
    } else {
      // Regular team admin
      const team = getTeamByAdminRole(admin.poste);
      if (!team) {
        return res.status(403).json({ error: 'Aucune équipe associée à ce poste.' });
      }
      const placeholders = team.memberRoles.map(() => '?').join(', ');
      const rows = await db.all(`
        SELECT nom, poste, last_checkin_date FROM users
        WHERE active = 1
          AND poste IN (${placeholders})
          AND nom NOT IN (
            SELECT DISTINCT nom FROM entries
            WHERE date = ?
               OR (
                 LOWER(LTRIM(RTRIM(tache))) IN ('absence', 'abssens', 'absens', 'absences')
                 AND date <= ?
                 AND COALESCE(date_fin, date) >= ?
               )
          )
        ORDER BY nom ASC
      `, [...team.memberRoles, checkDate, checkDate, checkDate]);
      // Defense in depth: never leak another team's members
      const allowed = new Set(team.memberRoles.map(normalizeRole));
      missing = rows.filter(u => allowed.has(normalizeRole(u.poste)));
    }
    
    res.json({ date: checkDate, team: publicTeamInfo(admin.poste), count: missing.length, users: missing });
  } catch (err) {
    console.error('Error listing missed check-ins:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

app.post('/api/backup', async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const { runBackup } = require('./backup');
    const result = await runBackup();
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/alerts/test', async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const force = req.query.force === '1' || req.body?.force === true;
    
    // Super Admin can trigger all team alerts
    if (isSuperAdmin(admin.poste)) {
      const { runMissedCheckinAlerts } = require('./scheduler');
      const results = await runMissedCheckinAlerts({ force });
      return res.json({ success: true, channel: 'microsoft-teams', results });
    }
    
    // Team admin triggers their own team alert
    const result = await runTeamMissedCheckinAlert(admin.poste, { force });
    res.json({ success: true, channel: 'microsoft-teams', ...result });
  } catch (err) {
    console.error('Teams alert test failed:', err);
    const status = err.code === 'NO_WEBHOOK' ? 400 : 500;
    res.status(status).json({ success: false, error: err.message });
  }
});

app.post('/api/alerts/morning-test', async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    // Each TL notifies only their own team channel
    const result = await runMorningReminder({ force: true, adminRole: admin.poste });
    res.json({ success: true, channel: 'microsoft-teams', ...result });
  } catch (err) {
    const status = err.code === 'NO_WEBHOOK' || err.code === 'NO_TEAM' ? 400 : 500;
    res.status(status).json({ success: false, error: err.message });
  }
});

// ── Daily Hours Tracking (Super Admin) ────────────────────────────────────────
app.get('/api/daily-hours-status', async (req, res) => {
  try {
    const caller = await requireCaller(req, res);
    if (!caller) return;
    if (!isSuperAdmin(caller.poste)) {
      return res.status(403).json({ error: 'Accès réservé au Super Admin.' });
    }
    
    const checkDate = req.query.date || todayISO();
    const teamFilter = req.query.team;
    const expectedHours = 9;
    
    let users;
    if (teamFilter && teamFilter !== 'all') {
      // Filter users by team (excluding Super Admin)
      const teamRoles = getTeamRolesByFilter(teamFilter);
      if (teamRoles.length > 0) {
        const placeholders = teamRoles.map(() => '?').join(', ');
        users = await db.all(`SELECT nom, poste FROM users WHERE active = 1 AND poste IN (${placeholders}) AND nom != ? ORDER BY nom ASC`, [...teamRoles, caller.nom]);
      } else {
        users = [];
      }
    } else {
      // Get all active users (excluding Super Admin)
      users = await db.all(`SELECT nom, poste FROM users WHERE active = 1 AND nom != ? ORDER BY nom ASC`, [caller.nom]);
    }
    
    const userHours = [];
    for (const u of users) {
      const rows = await db.all(`
        SELECT tache, start_time, heures FROM entries
        WHERE nom = ? AND (
          date = ? OR (
            LOWER(LTRIM(RTRIM(tache))) IN ('absence','abssens','absens','absences')
            AND date <= ? AND COALESCE(date_fin, date) >= ?
          )
        )`, [u.nom, checkDate, checkDate, checkDate]);
      const totalHours = Math.round(realDayHours(rows) * 100) / 100;
      const shortfall = Math.round(Math.max(0, expectedHours - totalHours) * 100) / 100;
      userHours.push({ nom: u.nom, poste: u.poste, totalHours, expectedHours, isComplete: totalHours >= expectedHours, shortfall });
    }
    userHours.sort((a, b) => {
      if (a.isComplete !== b.isComplete) return a.isComplete ? 1 : -1;
      return b.shortfall - a.shortfall;
    });
    res.json({ date: checkDate, expectedHours, users: userHours, incompleteCount: userHours.filter(u => !u.isComplete).length, totalUsers: userHours.length });
  } catch (err) {
    console.error('Error getting daily hours status:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

// ── Email API ─────────────────────────────────────────────────────────────────

const nodemailer = require('nodemailer');

// Create email transporter
let mailTransporter = null;

function getMailTransporter() {
  if (!mailTransporter) {
    const smtpConfig = {
      host: process.env.SMTP_HOST || 'smtp.office365.com',
      port: parseInt(process.env.SMTP_PORT || '587'),
      secure: process.env.SMTP_SECURE === 'true', // true for 465, false for other ports
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASSWORD
      }
    };
    
    if (!smtpConfig.auth.user || !smtpConfig.auth.pass) {
      console.warn('SMTP credentials not configured in .env file');
      return null;
    }
    
    mailTransporter = nodemailer.createTransport(smtpConfig);
  }
  return mailTransporter;
}

// GET /api/user-email — get user's email address
app.get('/api/user-email', async (req, res) => {
  const { nom } = req.query;
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  
  if (!nom) {
    return res.status(400).json({ error: 'nom requis.' });
  }
  
  try {
    const user = await db.get('SELECT email FROM users WHERE nom = ? AND active = 1', [nom]);
    if (!user) {
      return res.status(404).json({ error: 'Utilisateur introuvable.' });
    }
    res.json({ email: user.email || null });
  } catch (err) {
    console.error('Error fetching user email:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

// POST /api/send-email — send individual reminder email
app.post('/api/send-email', async (req, res) => {
  const { to_nom, message } = req.body;
  
  if (!to_nom || !message || !message.trim()) {
    return res.status(400).json({ error: 'to_nom et message requis.' });
  }
  
  try {
    // Only an admin (team leader / super admin) can send, and always in their own name
    const sender = await requireAdmin(req, res);
    if (!sender) return;
    const from_nom = sender.nom;
    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    
    // Get recipient info including email
    const recipient = await db.get('SELECT nom, poste, email, active FROM users WHERE nom = ?', [to_nom]);
    if (!recipient || recipient.active === 0) {
      return res.status(404).json({ error: 'Destinataire introuvable.' });
    }
    
    if (!recipient.email) {
      return res.status(400).json({ error: `L'adresse email de ${to_nom} n'est pas configurée.` });
    }
    
    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(recipient.email)) {
      return res.status(400).json({ error: `L'adresse email de ${to_nom} est invalide.` });
    }
    
    // Get mail transporter
    const transporter = getMailTransporter();
    if (!transporter) {
      return res.status(500).json({ error: 'Configuration email manquante. Veuillez configurer SMTP_USER et SMTP_PASSWORD dans le fichier .env' });
    }
    
    // Prepare email
    const mailOptions = {
      from: process.env.SMTP_FROM || `"RESENS Time Tracker" <${process.env.SMTP_USER}>`,
      to: recipient.email,
      subject: 'Rappel - Saisie des heures RESENS',
      text: message,
      html: `
        <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; background-color: #f4f7f9;">
          <div style="background-color: #1B3759; padding: 20px; border-radius: 10px 10px 0 0;">
            <h2 style="color: #fff; margin: 0; font-size: 24px;">📊 RESENS Time Tracker</h2>
          </div>
          <div style="background-color: #fff; padding: 30px; border-radius: 0 0 10px 10px; box-shadow: 0 2px 10px rgba(0,0,0,0.1);">
            <p style="font-size: 16px; color: #243447; margin-bottom: 20px;">Bonjour <strong>${esc(recipient.nom)}</strong>,</p>
            <div style="background-color: #EFF6FF; border-left: 4px solid: #0099CE; padding: 15px; margin: 20px 0; border-radius: 5px;">
              <p style="margin: 0; color: #243447; white-space: pre-wrap; line-height: 1.6;">${esc(message).replace(/\n/g, '<br>')}</p>
            </div>
            <p style="font-size: 14px; color: #6B7A8C; margin-top: 30px;">
              Cordialement,<br>
              <strong>${esc(sender.nom)}</strong><br>
              ${esc(sender.poste)}
            </p>
            <hr style="border: none; border-top: 1px solid #E1E7EC; margin: 20px 0;">
            <p style="font-size: 12px; color: #6B7A8C; text-align: center; margin: 0;">
              Ce message a été envoyé automatiquement par RESENS Time Tracker
            </p>
          </div>
        </div>
      `
    };
    
    // Send email
    await transporter.sendMail(mailOptions);
    
    // Log the sent email (optional - store in database)
    console.log(`Email sent from ${from_nom} to ${to_nom} (${recipient.email})`);
    
    res.json({ success: true, email: recipient.email });
    
  } catch (err) {
    console.error('Error sending email:', err);
    res.status(500).json({ error: `Erreur lors de l'envoi de l'email: ${err.message}` });
  }
});

// ── Centralized Error Handler ─────────────────────────────────────────────────
// Catches any unhandled errors thrown inside asyncHandler-wrapped routes
// and returns a consistent JSON error response instead of crashing.
app.use((err, req, res, next) => {
  console.error(`[ERROR] ${req.method} ${req.path} —`, err.message || err);
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  const message = status < 500
    ? (err.message || 'Requête invalide.')
    : 'Erreur interne du serveur.';
  res.status(status).json({ error: message });
});

// ── Streak Management ────────────────────────────────────────────────────────

/**
 * Calculate and update user streak
 * Streak grows when user enters the app on consecutive working days
 * Streak breaks when user doesn't enter app for 2+ consecutive working days
 * Hours don't matter - just app usage (any entry = app usage)
 */
async function updateUserStreak(nom, checkDate = null) {
  const today = checkDate || todayISO();
  const todayDate = new Date(today + 'T12:00:00');
  const dayOfWeek = todayDate.getDay(); // 0=Sunday, 1=Monday, ..., 6=Saturday
  
  // Skip weekends - don't update streak on weekends
  if (dayOfWeek === 0 || dayOfWeek === 6) {
    console.log(`Skipping streak update for ${today} (weekend)`);
    return null;
  }
  
  try {
    const user = await db.get(
      'SELECT nom, streak_current, streak_best, last_streak_date, pet_level, pet_happiness FROM users WHERE nom = ?',
      [nom]
    );
    
    if (!user) return;
    
    // Check if user entered the app today (any entry counts)
    const entries = await db.all(
      'SELECT TOP 1 id FROM entries WHERE nom = ? AND date = ?',
      [nom, today]
    );
    
    const usedAppToday = entries.length > 0;
    
    if (usedAppToday) {
      const lastStreakDate = user.last_streak_date;
      let newStreak = user.streak_current || 0;
      let happinessBonus = 0;
      let shouldUpdate = false;
      
      if (!lastStreakDate) {
        // First time ever entering the app - grow from day 0 to day 1
        newStreak = 1;
        happinessBonus = 15;
        shouldUpdate = true;
      } else {
        const lastDate = new Date(lastStreakDate + 'T12:00:00');
        const currentDate = new Date(today + 'T12:00:00');
        
        // Count working days between dates
        const workingDaysBetween = countWorkingDaysBetween(lastDate, currentDate);
        
        if (workingDaysBetween === 1) {
          // Next consecutive working day - grow streak
          newStreak = (user.streak_current || 0) + 1;
          happinessBonus = Math.min(20, 5 + newStreak * 2);
          shouldUpdate = true;
        } else if (workingDaysBetween >= 2) {
          // Missed 2+ working days - streak resets to 1 (they're using app today)
          newStreak = 1;
          happinessBonus = 10;
          shouldUpdate = true;
        } else if (workingDaysBetween === 0) {
          // Same day - check if we need to update
          if (lastStreakDate !== today) {
            // Different date but 0 working days between (shouldn't happen, but handle it)
            newStreak = user.streak_current || 1;
            happinessBonus = 5;
            shouldUpdate = true;
          } else {
            // Already entered app today, no change needed
            return user;
          }
        }
      }
      
      if (shouldUpdate) {
        const newBest = Math.max(newStreak, user.streak_best || 0);
        const newHappiness = Math.min(100, (user.pet_happiness || 50) + happinessBonus);
        const newLevel = Math.floor(newStreak / 7) + 1; // Level up every 7 working days
        
        await db.run(
          'UPDATE users SET streak_current = ?, streak_best = ?, last_streak_date = ?, pet_happiness = ?, pet_level = ? WHERE nom = ?',
          [newStreak, newBest, today, newHappiness, newLevel, nom]
        );
        
        console.log(`Streak updated for ${nom}: ${user.streak_current || 0} -> ${newStreak}`);
        
        return { 
          streak_current: newStreak, 
          streak_best: newBest, 
          last_streak_date: today,
          pet_happiness: newHappiness,
          pet_level: newLevel
        };
      }
    }
    
    return user;
  } catch (err) {
    console.error('Error updating streak:', err);
    return null;
  }
}

// Helper function to count working days between two dates
function countWorkingDaysBetween(startDate, endDate) {
  if (startDate >= endDate) return 0;
  
  let count = 0;
  const current = new Date(startDate);
  current.setDate(current.getDate() + 1); // Start from next day
  
  while (current <= endDate) {
    const dayOfWeek = current.getDay();
    // Count only working days (Monday=1 to Friday=5)
    if (dayOfWeek >= 1 && dayOfWeek <= 5) {
      count++;
    }
    current.setDate(current.getDate() + 1);
  }
  
  return count;
}

// API endpoint to get user streak and pet info
app.get('/api/pet/:nom', async (req, res) => {
  try {
    const { nom } = req.params;
    const user = await db.get(
      'SELECT streak_current, streak_best, last_streak_date, pet_name, pet_level, pet_happiness FROM users WHERE nom = ?',
      [nom]
    );
    
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    
    // Check if streak should be reset (missed 2+ days)
    if (user.last_streak_date) {
      const lastDate = new Date(user.last_streak_date + 'T12:00:00');
      const today = new Date(todayISO() + 'T12:00:00');
      const daysDiff = Math.floor((today - lastDate) / (1000 * 60 * 60 * 24));
      
      if (daysDiff >= 2 && user.streak_current > 0) {
        // Streak died - reset to 0 and make pet sad
        await db.run(
          'UPDATE users SET streak_current = 0, pet_happiness = CASE WHEN pet_happiness > 20 THEN pet_happiness - 20 ELSE 10 END WHERE nom = ?',
          [nom]
        );
        user.streak_current = 0;
        user.pet_happiness = Math.max(user.pet_happiness - 20, 10);
      }
    }
    
    res.json({
      streak_current: user.streak_current || 0,
      streak_best: user.streak_best || 0,
      last_streak_date: user.last_streak_date,
      pet_name: user.pet_name || null,
      pet_level: user.pet_level || 1,
      pet_happiness: user.pet_happiness || 50
    });
  } catch (err) {
    console.error('Error fetching pet data:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// API endpoint to update pet name
app.post('/api/pet/:nom/name', async (req, res) => {
  try {
    const { nom } = req.params;
    const { petName } = req.body;
    
    if (!petName || petName.length > 50) {
      return res.status(400).json({ error: 'Pet name must be 1-50 characters' });
    }
    
    await db.run('UPDATE users SET pet_name = ? WHERE nom = ?', [petName, nom]);
    res.json({ success: true, pet_name: petName });
  } catch (err) {
    console.error('Error updating pet name:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// API endpoint to get user streak info
app.get('/api/streak/:nom', async (req, res) => {
  try {
    const { nom } = req.params;
    const user = await db.get(
      'SELECT streak_current, streak_best, last_streak_date FROM users WHERE nom = ?',
      [nom]
    );
    
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    
    // Check if streak should be reset (missed 2+ days)
    if (user.last_streak_date) {
      const lastDate = new Date(user.last_streak_date + 'T12:00:00');
      const today = new Date(todayISO() + 'T12:00:00');
      const daysDiff = Math.floor((today - lastDate) / (1000 * 60 * 60 * 24));
      
      if (daysDiff >= 2 && user.streak_current > 0) {
        // Streak died - reset to 0
        await db.run(
          'UPDATE users SET streak_current = 0 WHERE nom = ?',
          [nom]
        );
        user.streak_current = 0;
      }
    }
    
    res.json({
      streak_current: user.streak_current || 0,
      streak_best: user.streak_best || 0,
      last_streak_date: user.last_streak_date
    });
  } catch (err) {
    console.error('Error fetching streak:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ── Server Initialization ─────────────────────────────────────────────────────

init().then(() => {
  app.listen(port, '0.0.0.0', () => {
    console.log(`RESENS Backend ready on http://0.0.0.0:${port}`);
    console.log(`Health check: http://localhost:${port}/api/health`);
  });
}).catch(err => {
  console.error('Database connection failed, server start cancelled:', err);
});
