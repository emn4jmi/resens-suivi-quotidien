require('dotenv').config();

const crypto = require('crypto');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const { getDb, closeDb } = require('./db');

const sourcePath = path.resolve(
  process.env.SQLITE_SOURCE_PATH || path.join(__dirname, 'database.sqlite')
);
const force = process.argv.includes('--force');

function sha256(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function sorted(values) {
  return [...values].map(String).sort();
}

function equalArrays(a, b) {
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

function setIdentityImportPermissions(grant) {
  const login = process.env.DB_USER || 'resens_app';
  const database = process.env.DB_NAME || 'RESENS_TimeTracker';
  const server = `${process.env.DB_SERVER || 'localhost'}\\${process.env.DB_INSTANCE || 'SQLEXPRESS'}`;
  if (!/^[A-Za-z0-9_]+$/.test(login) || !/^[A-Za-z0-9_]+$/.test(database)) {
    throw new Error('DB_USER and DB_NAME must contain only letters, numbers, and underscores.');
  }
  const verb = grant ? 'GRANT' : 'REVOKE';
  const query =
    `${verb} ALTER ON OBJECT::dbo.users TO [${login}]; ` +
    `${verb} ALTER ON OBJECT::dbo.projets TO [${login}];`;
  execFileSync('sqlcmd', ['-S', server, '-E', '-d', database, '-b', '-Q', query], {
    stdio: 'pipe'
  });
}

async function main() {
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`SQLite source not found: ${sourcePath}`);
  }

  const snapshotDir = path.join(__dirname, 'migration-backups');
  fs.mkdirSync(snapshotDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const snapshotPath = path.join(snapshotDir, `database-before-sqlserver-${stamp}.sqlite`);
  fs.copyFileSync(sourcePath, snapshotPath);
  const sourceHash = sha256(sourcePath);
  const snapshotHash = sha256(snapshotPath);
  if (sourceHash !== snapshotHash) throw new Error('SQLite safety snapshot hash mismatch.');

  const sqlite = await open({ filename: sourcePath, driver: sqlite3.Database });
  const sqlDb = await getDb();

  try {
    const source = {
      users: await sqlite.all('SELECT * FROM users ORDER BY id'),
      entries: await sqlite.all('SELECT * FROM entries ORDER BY id'),
      projects: await sqlite.all('SELECT * FROM projets ORDER BY id')
    };
    const targetBefore = await sqlDb.get(`
      SELECT
        (SELECT COUNT(*) FROM users) AS users_count,
        (SELECT COUNT(*) FROM entries) AS entries_count,
        (SELECT COUNT(*) FROM projets) AS projects_count
    `);
    const targetRows = targetBefore.users_count + targetBefore.entries_count + targetBefore.projects_count;
    if (targetRows > 0 && !force) {
      throw new Error(
        `SQL Server is not empty (${targetRows} rows). Migration refused. ` +
        'Use --force only after taking a SQL Server backup.'
      );
    }

    setIdentityImportPermissions(true);
    try {
      await sqlDb.transaction(async tx => {
        if (force) {
          await tx.run('DELETE FROM entries; DELETE FROM projets; DELETE FROM users;');
        }

        let userInsertSql = 'SET IDENTITY_INSERT users ON;\n';
        const userInsertParams = [];
        for (const user of source.users) {
          userInsertSql += `INSERT INTO users (id, nom, poste, last_checkin_date, is_admin, active)
            VALUES (?, ?, ?, ?, ?, ?);\n`;
          userInsertParams.push(
            user.id, user.nom, user.poste, user.last_checkin_date || null,
            user.is_admin ? 1 : 0, user.active === 0 ? 0 : 1
          );
        }
        userInsertSql += 'SET IDENTITY_INSERT users OFF;';
        await tx.run(userInsertSql, userInsertParams);

        let projectInsertSql = 'SET IDENTITY_INSERT projets ON;\n';
        const projectInsertParams = [];
        for (const project of source.projects) {
          projectInsertSql += 'INSERT INTO projets (id, nom) VALUES (?, ?);\n';
          projectInsertParams.push(project.id, project.nom);
        }
        projectInsertSql += 'SET IDENTITY_INSERT projets OFF;';
        await tx.run(projectInsertSql, projectInsertParams);

        for (const entry of source.entries) {
          await tx.run(
            `INSERT INTO entries (
               id, date, nom, poste, tache, projet, client, heures,
               start_time, end_time, collaboration_id, statut, [desc]
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              entry.id, entry.date, entry.nom, entry.poste, entry.tache, entry.projet,
              entry.client || '', Number(entry.heures), entry.start_time || null,
              entry.end_time || null, entry.collaboration_id || null,
              entry.statut, entry.desc || ''
            ]
          );
        }
      });
    } finally {
      setIdentityImportPermissions(false);
    }

    const target = {
      users: await sqlDb.all('SELECT * FROM users ORDER BY id'),
      entries: await sqlDb.all('SELECT * FROM entries ORDER BY id'),
      projects: await sqlDb.all('SELECT * FROM projets ORDER BY id')
    };

    const sourceHours = source.entries.reduce((sum, row) => sum + Number(row.heures), 0);
    const targetHours = target.entries.reduce((sum, row) => sum + Number(row.heures), 0);
    const sourceCollaborations = source.entries.filter(row => row.collaboration_id).map(row => row.collaboration_id);
    const targetCollaborations = target.entries.filter(row => row.collaboration_id).map(row => row.collaboration_id);

    const checks = {
      users_count: source.users.length === target.users.length,
      entries_count: source.entries.length === target.entries.length,
      projects_count: source.projects.length === target.projects.length,
      user_ids: equalArrays(source.users.map(row => row.id), target.users.map(row => row.id)),
      entry_ids: equalArrays(source.entries.map(row => row.id), target.entries.map(row => row.id)),
      project_ids: equalArrays(source.projects.map(row => row.id), target.projects.map(row => row.id)),
      total_hours: Math.abs(sourceHours - targetHours) < 0.001,
      collaborations: equalArrays(sourceCollaborations, targetCollaborations)
    };
    const failed = Object.entries(checks).filter(([, passed]) => !passed).map(([name]) => name);
    if (failed.length) {
      throw new Error(`Migration reconciliation failed: ${failed.join(', ')}`);
    }

    console.log(JSON.stringify({
      success: true,
      source: sourcePath,
      snapshot: snapshotPath,
      sha256: sourceHash,
      counts: {
        users: target.users.length,
        entries: target.entries.length,
        projects: target.projects.length
      },
      total_hours: targetHours,
      checks
    }, null, 2));
  } finally {
    await sqlite.close();
    await closeDb();
  }
}

main().catch(err => {
  console.error('SQL Server migration failed:', err.message);
  process.exitCode = 1;
});
