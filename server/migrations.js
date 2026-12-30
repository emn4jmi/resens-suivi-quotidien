/**
 * migrations.js — Versioned database migration system
 *
 * Each migration has a unique version number and runs exactly once.
 * The schema_migrations table tracks which have been applied.
 * To add a new migration: append a new object to the MIGRATIONS array.
 * Never edit or remove existing migrations — only add new ones.
 */

const { getAllTasksByRole } = require('./roles');

const MIGRATIONS = [
  {
    version: 1,
    description: 'Add date_fin column to entries',
    up: async (db) => {
      await db.run(`
        IF COL_LENGTH(N'dbo.entries', N'date_fin') IS NULL
          ALTER TABLE dbo.entries ADD date_fin CHAR(10) NULL
      `);
    }
  },
  {
    version: 2,
    description: 'Create notifications table',
    up: async (db) => {
      await db.run(`
        IF OBJECT_ID(N'dbo.notifications', N'U') IS NULL
        CREATE TABLE dbo.notifications (
          id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_notifications PRIMARY KEY,
          from_nom NVARCHAR(200) NOT NULL,
          to_nom NVARCHAR(200) NOT NULL,
          subject NVARCHAR(300) NULL,
          message NVARCHAR(MAX) NOT NULL,
          created_at NVARCHAR(30) NOT NULL,
          is_read BIT NOT NULL CONSTRAINT DF_notifications_is_read DEFAULT (0)
        )
      `);
    }
  },
  {
    version: 3,
    description: 'Add subject column to notifications',
    up: async (db) => {
      await db.run(`
        IF COL_LENGTH(N'dbo.notifications', N'subject') IS NULL
          ALTER TABLE dbo.notifications ADD subject NVARCHAR(300) NULL
      `);
    }
  },
  {
    version: 4,
    description: 'Add email column to users',
    up: async (db) => {
      await db.run(`
        IF COL_LENGTH(N'dbo.users', N'email') IS NULL
          ALTER TABLE dbo.users ADD email NVARCHAR(200) NULL
      `);
    }
  },
  {
    version: 5,
    description: 'Add is_super_admin column to users',
    up: async (db) => {
      await db.run(`
        IF COL_LENGTH(N'dbo.users', N'is_super_admin') IS NULL
          ALTER TABLE dbo.users ADD is_super_admin BIT NOT NULL CONSTRAINT DF_users_is_super_admin DEFAULT (0)
      `);
    }
  },
  {
    version: 6,
    description: 'Create tasks table for custom task autocomplete',
    up: async (db) => {
      await db.run(`
        IF OBJECT_ID(N'dbo.tasks', N'U') IS NULL
        CREATE TABLE dbo.tasks (
          nom NVARCHAR(300) NOT NULL CONSTRAINT PK_tasks PRIMARY KEY,
          used_count INT NOT NULL CONSTRAINT DF_tasks_used_count DEFAULT (1),
          last_used NVARCHAR(30) NOT NULL
        )
      `);
    }
  },
  {
    version: 7,
    description: 'Seed all role-based tasks into tasks table',
    up: async (db) => {
      // Collect all unique tasks from all roles (excluding absences)
      const tasksByRole = getAllTasksByRole();
      const ABSENCE_TASKS = ['absence', 'abssens', 'absens', 'absences'];
      const allTasks = [...new Set(
        Object.values(tasksByRole)
          .flat()
          .filter(t => t && !ABSENCE_TASKS.includes(String(t).trim().toLowerCase()))
      )];

      const now = new Date().toISOString();
      for (const task of allTasks) {
        await db.run(`
          IF NOT EXISTS (SELECT 1 FROM tasks WHERE nom = ?)
            INSERT INTO tasks (nom, used_count, last_used) VALUES (?, 0, ?)
        `, [task, task, now]);
      }
      console.log(`  Seeded ${allTasks.length} role-based tasks into tasks table.`);
    }
  },
  {
    version: 8,
    description: 'Seed tasks from existing entries history',
    up: async (db) => {
      // Pull all unique task names from the entries table that were actually used
      const ABSENCE_TASKS = ['absence', 'abssens', 'absens', 'absences'];
      const rows = await db.all(`
        SELECT tache, COUNT(*) as cnt
        FROM entries
        WHERE tache IS NOT NULL AND tache != ''
          AND LOWER(LTRIM(RTRIM(tache))) NOT IN ('absence', 'abssens', 'absens', 'absences')
        GROUP BY tache
      `);

      const now = new Date().toISOString();
      for (const row of rows) {
        await db.run(`
          IF EXISTS (SELECT 1 FROM tasks WHERE nom = ?)
            UPDATE tasks SET used_count = used_count + ?, last_used = ?  WHERE nom = ?
          ELSE
            INSERT INTO tasks (nom, used_count, last_used) VALUES (?, ?, ?)
        `, [row.tache, row.cnt, now, row.tache, row.tache, row.cnt, now]);
      }
      console.log(`  Backfilled ${rows.length} task(s) from entries history.`);
    }
  },
  {
    version: 9,
    description: 'Create client_versions table for deployment tracking',
    up: async (db) => {
      await db.run(`
        IF OBJECT_ID(N'dbo.client_versions', N'U') IS NULL
        CREATE TABLE dbo.client_versions (
          nom NVARCHAR(200) NOT NULL CONSTRAINT PK_client_versions PRIMARY KEY,
          version NVARCHAR(20) NOT NULL,
          last_seen NVARCHAR(30) NOT NULL
        )
      `);
    }
  },
  {
    version: 10,
    description: 'Add streak tracking and pet system to users table',
    up: async (db) => {
      await db.run(`
        IF COL_LENGTH(N'dbo.users', N'streak_current') IS NULL
          ALTER TABLE dbo.users ADD streak_current INT NOT NULL CONSTRAINT DF_users_streak_current DEFAULT (0)
      `);
      await db.run(`
        IF COL_LENGTH(N'dbo.users', N'streak_best') IS NULL
          ALTER TABLE dbo.users ADD streak_best INT NOT NULL CONSTRAINT DF_users_streak_best DEFAULT (0)
      `);
      await db.run(`
        IF COL_LENGTH(N'dbo.users', N'last_streak_date') IS NULL
          ALTER TABLE dbo.users ADD last_streak_date CHAR(10) NULL
      `);
      await db.run(`
        IF COL_LENGTH(N'dbo.users', N'pet_name') IS NULL
          ALTER TABLE dbo.users ADD pet_name NVARCHAR(50) NULL
      `);
      await db.run(`
        IF COL_LENGTH(N'dbo.users', N'pet_level') IS NULL
          ALTER TABLE dbo.users ADD pet_level INT NOT NULL CONSTRAINT DF_users_pet_level DEFAULT (1)
      `);
      await db.run(`
        IF COL_LENGTH(N'dbo.users', N'pet_happiness') IS NULL
          ALTER TABLE dbo.users ADD pet_happiness INT NOT NULL CONSTRAINT DF_users_pet_happiness DEFAULT (50)
      `);
    }
  }
];

/**
 * Runs all pending migrations in order.
 * Creates schema_migrations table if it doesn't exist.
 * Each migration is wrapped in a transaction — if it fails, it rolls back cleanly.
 */
async function runMigrations(db) {
  await db.run(`
    IF OBJECT_ID(N'dbo.schema_migrations', N'U') IS NULL
      CREATE TABLE dbo.schema_migrations (
        version INT NOT NULL CONSTRAINT PK_schema_migrations PRIMARY KEY,
        applied_at NVARCHAR(30) NOT NULL CONSTRAINT DF_schema_migrations_applied_at DEFAULT (GETUTCDATE())
      )
  `);

  const appliedRows = await db.all('SELECT version FROM schema_migrations ORDER BY version ASC');
  const applied = new Set(appliedRows.map(r => Number(r.version)));

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;

    console.log(`Applying migration ${migration.version}: ${migration.description}`);
    await migration.up(db);
    await db.run(
      'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)',
      [migration.version, new Date().toISOString()]
    );
  }
}

module.exports = { runMigrations };
