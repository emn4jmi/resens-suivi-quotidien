require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { getDb } = require('./db');
const { startScheduler, runTeamMissedCheckinAlert, runMorningReminder } = require('./scheduler');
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
  canViewUser,
  canManageUser,
  publicTeamInfo,
  normalizeRole
} = require('./teams');

const app = express();
const port = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

let db = null;

const ABSENCE_TASK_ALIASES = ['absence', 'abssens', 'absens', 'absences'];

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

async function ensureSchema() {
  try {
    const row = await db.get(`
      SELECT COL_LENGTH(N'dbo.entries', N'date_fin') AS col_len
    `);
    if (row && row.col_len == null) {
      await db.run(`ALTER TABLE dbo.entries ADD date_fin CHAR(10) NULL`);
      console.log('Schema updated: entries.date_fin added.');
    }
  } catch (err) {
    console.warn('Could not ensure entries.date_fin automatically:', err.message);
    console.warn('Run this as SQL admin if needed: ALTER TABLE dbo.entries ADD date_fin CHAR(10) NULL;');
  }
}

async function init() {
  const maxAttempts = Math.max(1, Number(process.env.DB_STARTUP_RETRIES || 20));
  const delayMs = Math.max(500, Number(process.env.DB_STARTUP_RETRY_MS || 3000));
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      db = await getDb();
      await ensureSchema();
      console.log(`SQL Server database connected successfully (attempt ${attempt}).`);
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
  const { nom, poste } = req.body;
  if (!nom || !poste) {
    return res.status(400).json({ error: 'Nom et poste requis.' });
  }

  try {
    const roleAdmin = isTeamAdminRole(poste) ? 1 : 0;

    const existing = await db.get('SELECT * FROM users WHERE nom = ?', [nom]);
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
      'SELECT nom, poste, is_admin, active, last_checkin_date FROM users WHERE nom = ?',
      [nom]
    );
    res.json({
      success: true,
      user: {
        nom: user.nom,
        poste: user.poste,
        is_admin: !!user.is_admin,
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
    const users = all
      .filter(target => canViewUser(caller, target))
      .map(target => ({
        ...target,
        is_admin: isTeamAdminRole(target.poste),
        active: target.active !== 0,
        manageable: canManageUser(caller, target)
      }));

    res.json({
      team: publicTeamInfo(caller.poste),
      users
    });
  } catch (err) {
    console.error('Error getting scoped team:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

app.get('/api/projets', async (req, res) => {
  try {
    const list = await db.all('SELECT nom FROM projets ORDER BY nom ASC');
    res.json(list.map(p => p.nom));
  } catch (err) {
    console.error('Error getting projects:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

app.post('/api/projets', async (req, res) => {
  const { nom } = req.body;
  if (!nom) {
    return res.status(400).json({ error: 'Nom du projet requis.' });
  }

  try {
    await db.run(
      'IF NOT EXISTS (SELECT 1 FROM projets WHERE nom = ?) INSERT INTO projets (nom) VALUES (?)',
      [nom, nom]
    );
    res.json({ success: true });
  } catch (err) {
    console.error('Error adding project:', err);
    res.status(500).json({ error: 'Erreur de base de données.' });
  }
});

app.post('/api/entries', async (req, res) => {
  const {
    id, date, nom, poste, tache, projet, client, heures,
    start_time, end_time, collaborator, essai, statut, desc, date_fin
  } = req.body;
  const clientName = typeof client === 'string' ? client.trim() : '';
  const essaiName = typeof essai === 'string' ? essai.trim() : '';
  const isAbsence = isAbsenceTaskName(tache);
  const dateFin = isAbsence ? normalizeAbsenceDateFin(date, date_fin) : null;
  if (!date || !nom || !poste || !tache || !projet || !clientName || heures === undefined) {
    return res.status(400).json({ error: 'Champs obligatoires manquants.' });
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
      await tx.run(
        'IF NOT EXISTS (SELECT 1 FROM projets WHERE nom = ?) INSERT INTO projets (nom) VALUES (?)',
        [projet, projet]
      );
    });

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

app.get('/api/entries', async (req, res) => {
  const { du, au, nom, poste } = req.query;
  let query = 'SELECT * FROM entries WHERE 1=1';
  const params = [];

  const caller = await requireCaller(req, res);
  if (!caller) return;
  const team = getTeamByAdminRole(caller.poste);
  if (team) {
    const roles = [team.adminRole, ...team.memberRoles];
    query += ` AND (nom = ? OR poste IN (${roles.map(() => '?').join(', ')}))`;
    params.push(caller.nom, ...roles);
  } else {
    query += ' AND nom = ?';
    params.push(caller.nom);
  }

  if (du && au && du === au) {
    // Jour précis : activités du jour + absences qui couvrent ce jour + absences futures planifiées
    query += ` AND (
      date = ?
      OR (
        LOWER(LTRIM(RTRIM(tache))) IN ('absence', 'abssens', 'absens', 'absences')
        AND date <= ?
        AND ISNULL(date_fin, date) >= ?
      )
      OR (
        LOWER(LTRIM(RTRIM(tache))) IN ('absence', 'abssens', 'absens', 'absences')
        AND date > ?
      )
    )`;
    params.push(du, du, du, du);
  } else {
    if (du) {
      query += ' AND ISNULL(date_fin, date) >= ?';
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
  const { date, tache, projet, client, heures, start_time, end_time, essai, statut, desc, nom, date_fin } = req.body;
  const clientName = typeof client === 'string' ? client.trim() : '';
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
      await db.run(
        'IF NOT EXISTS (SELECT 1 FROM projets WHERE nom = ?) INSERT INTO projets (nom) VALUES (?)',
        [projet, projet]
      );
    }

    const updated = await db.get('SELECT * FROM entries WHERE id = ?', [id]);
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
             AND ISNULL(date_fin, date) >= ?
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
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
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
               AND ISNULL(date_fin, date) >= ?
             )
        )
      ORDER BY nom ASC
    `, [...team.memberRoles, checkDate, checkDate, checkDate]);
    // Defense in depth: never leak another team's members
    const allowed = new Set(team.memberRoles.map(normalizeRole));
    const missing = rows.filter(u => allowed.has(normalizeRole(u.poste)));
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

init().then(() => {
  app.listen(port, '0.0.0.0', () => {
    console.log(`RESENS Backend ready on http://0.0.0.0:${port}`);
    console.log(`Health check: http://localhost:${port}/api/health`);
  });
}).catch(err => {
  console.error('Database connection failed, server start cancelled:', err);
});
