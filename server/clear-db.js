/**
 * Wipe application data for a clean production start.
 * Keeps schema, logins, and permissions. Deletes users, entries, projets.
 *
 * Usage: node clear-db.js
 * Optional: node clear-db.js --no-backup
 */
require('dotenv').config();

const { getDb, closeDb } = require('./db');
const { runBackup } = require('./backup');

async function clearDatabase() {
  const skipBackup = process.argv.includes('--no-backup');
  if (!skipBackup) {
    console.log('Creating safety backup before wipe...');
    try {
      const result = await runBackup();
      console.log('Backup OK:', result.path || result);
    } catch (err) {
      console.error('Backup failed:', err.message || err);
      console.error('Aborting wipe. Re-run with --no-backup to skip backup (not recommended).');
      process.exit(1);
    }
  }

  const db = await getDb();
  const before = {
    users: (await db.get('SELECT COUNT(*) AS n FROM users'))?.n || 0,
    entries: (await db.get('SELECT COUNT(*) AS n FROM entries'))?.n || 0,
    projets: (await db.get('SELECT COUNT(*) AS n FROM projets'))?.n || 0
  };
  console.log('Before:', before);

  await db.run('DELETE FROM entries');
  await db.run('DELETE FROM users');
  await db.run('DELETE FROM projets');

  try {
    await db.run("DBCC CHECKIDENT ('users', RESEED, 0)");
    await db.run("DBCC CHECKIDENT ('projets', RESEED, 0)");
  } catch (err) {
    console.warn('Identity reseed skipped:', err.message || err);
  }

  const after = {
    users: (await db.get('SELECT COUNT(*) AS n FROM users'))?.n || 0,
    entries: (await db.get('SELECT COUNT(*) AS n FROM entries'))?.n || 0,
    projets: (await db.get('SELECT COUNT(*) AS n FROM projets'))?.n || 0
  };
  console.log('After:', after);
  console.log('Database cleared. Users will re-register on first login.');
  await closeDb();
}

clearDatabase().catch(err => {
  console.error(err);
  process.exit(1);
});
