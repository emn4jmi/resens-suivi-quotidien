require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { getDb } = require('./db');

const BACKUP_DIR = process.env.SQL_BACKUP_DIR || '';
const KEEP_DAYS = Number(process.env.BACKUP_KEEP_DAYS || 30);

function ensureBackupDir(backupDir) {
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }
}

/**
 * Create a native SQL Server .bak file and prune old backups.
 */
async function runBackup() {
  const databaseName = process.env.DB_NAME || 'RESENS_TimeTracker';
  if (!/^[A-Za-z0-9_]+$/.test(databaseName)) {
    throw new Error('DB_NAME contains unsupported characters.');
  }

  const today = new Date().toLocaleDateString('en-CA');
  const time = new Date().toTimeString().slice(0, 8).replace(/:/g, '-');
  const db = await getDb();
  let backupDir = BACKUP_DIR;
  if (!backupDir) {
    const row = await db.get(
      "SELECT CAST(SERVERPROPERTY('InstanceDefaultBackupPath') AS NVARCHAR(4000)) AS backup_path"
    );
    backupDir = row?.backup_path;
  }
  if (!backupDir) throw new Error('SQL Server backup directory could not be determined.');
  ensureBackupDir(backupDir);
  const dest = path.resolve(backupDir, `${databaseName}-${today}-${time}.bak`);
  await db.run(`
    DECLARE @backupPath NVARCHAR(4000) = ?;
    BACKUP DATABASE [${databaseName}]
      TO DISK = @backupPath
      WITH INIT, CHECKSUM, NAME = N'RESENS automatic backup', STATS = 10
  `, [dest]);
  console.log(`SQL Server backup written: ${dest}`);

  pruneOldBackups(backupDir);
  return { ok: true, path: dest };
}

function pruneOldBackups(backupDir) {
  ensureBackupDir(backupDir);
  const files = fs.readdirSync(backupDir)
    .filter(f => f.toLowerCase().endsWith('.bak'))
    .map(f => ({
      name: f,
      full: path.join(backupDir, f),
      mtime: fs.statSync(path.join(backupDir, f)).mtimeMs
    }))
    .sort((a, b) => b.mtime - a.mtime);

  const toDelete = files.slice(KEEP_DAYS);
  for (const file of toDelete) {
    try {
      fs.unlinkSync(file.full);
      console.log(`Pruned old backup: ${file.name}`);
    } catch (err) {
      console.warn('Could not prune', file.name, err.message);
    }
  }
}

async function verifyBackup(backupPath) {
  const resolved = path.resolve(backupPath);
  const server = `${process.env.DB_SERVER || 'localhost'}\\${process.env.DB_INSTANCE || 'SQLEXPRESS'}`;
  const escapedPath = resolved.replace(/'/g, "''");
  execFileSync('sqlcmd', [
    '-S', server,
    '-E',
    '-b',
    '-Q', `RESTORE VERIFYONLY FROM DISK = N'${escapedPath}' WITH CHECKSUM;`
  ], { stdio: 'pipe' });
  return { ok: true, path: resolved };
}

module.exports = { runBackup, verifyBackup, BACKUP_DIR, KEEP_DAYS };
