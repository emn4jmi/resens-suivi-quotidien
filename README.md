# RESENS — Suivi Quotidien

Desktop time-tracking for the RESENS R&D / engineering team. One central Node.js API stores all machines' data in SQL Server Express.

```
time sheet/
├── server/     # Express API, SQL Server, Teams alerts, backups, Windows service
├── desktop/    # Electron app (tray, reminders, auto-update)
└── package.json
```

---

## Ops checklist (host PC)

1. Install Node.js, SQL Server Express and SSMS on the **always-on** host machine
2. Create `RESENS_TimeTracker` with `server/sql/setup.sql` and configure `server/.env`
3. Import the legacy data once with `npm run migrate:sqlserver`
4. Start the API with `npm start` and verify `/api/health`
5. Install it as a Windows service (Administrator): `npm run service:install` then `npm run service:ensure`
6. Open firewall TCP **3000** for clients (`service:ensure` does this); do not expose SQL Server port 1433
7. Configure and test the Teams webhook URLs
8. Put the API LAN URL in `desktop/config.defaults.json` before building installers (use the **PC hostname**, e.g. `http://DESKTOP-MT8KS42:3000`, so DHCP IP changes do not break clients)

---

## A) SQL Server and central API setup

```powershell
cd server
npm install
copy .env.example .env

# In SSMS/sqlcmd, use a strong password and put the same value in server/.env
sqlcmd -S ".\SQLEXPRESS" -E -b -i "sql\setup.sql" `
  -v DatabaseName="RESENS_TimeTracker" AppLogin="resens_app" AppPassword="YOUR_STRONG_PASSWORD"

# One-time import of all existing SQLite users, activities and projects
npm run migrate:sqlserver

npm start
```

Health: `http://localhost:3000/api/health`

The migration creates a SHA-256 verified safety copy under `server/migration-backups/`. Keep the original `server/database.sqlite` read-only until the SQL Server deployment and restored backup are verified.

The dedicated SQL login requires SQL Server **mixed authentication mode**. Enable “SQL Server and Windows Authentication mode” in SSMS server properties, restart `MSSQL$SQLEXPRESS`, and keep TCP 1433 restricted to the local host/firewall. Only the API port is exposed to desktop clients.

### Windows service (survives reboot)

Run PowerShell **as Administrator**:

```powershell
cd server
npm run service:install    # install + start
npm run service:ensure     # delayed auto-start, restart-on-crash, firewall TCP 3000
npm run service:restart    # after code/.env changes
npm run service:uninstall  # remove service
```

Service name: **RESENS Time Tracker**. Use **ensure** so the service recovers after crashes and starts after reboot (delayed, so SQL Server is ready).

Morning reminder: Mon–Fri at 08:30 posts to **RESENS Admin** (`ADMIN_ALERT_WEBHOOK_URL`) — add everyone there for the automatic reminder. Each TL can also click **Tester rappel 8h30** to notify **only their own** team channel (Indus / Lab / R&D). If the host boots late, `REMINDER_CATCHUP=true` sends today’s Admin reminder once when the API comes up.

### Important `.env` keys

| Variable | Meaning |
|----------|---------|
| `PORT` | API port (default `3000`) |
| `DB_SERVER` / `DB_PORT` | SQL Server host and TCP port |
| `DB_INSTANCE` | Named SQL Server instance (`SQLEXPRESS`) |
| `DB_NAME` | Central database (`RESENS_TimeTracker`) |
| `DB_USER` / `DB_PASSWORD` | Dedicated application login; server-only secret |
| `DB_POOL_MAX` | Maximum pooled SQL connections |
| `CRON_SCHEDULE` | Teams missed-check-in time (default `0 14 * * *`) |
| `BACKUP_CRON` | Nightly DB backup (default `0 2 * * *`) |
| `BACKUP_KEEP_DAYS` | Retention (default `30`) |
| `SQL_BACKUP_DIR` | Directory writable by the SQL Server service |
| `ALERT_SKIP_WEEKENDS` | `true` = no Teams alert Sat/Sun |
| `ADMIN_ALERT_WEBHOOK_URL` | General Teams webhook for the 08:30 reminder |
| `TL_INDUSTRIAL_WEBHOOK_URL` | 14:00 alert for the Industrial/Process/Energy TL (falls back to admin webhook if empty) |
| `LAB_TEAM_LEADER_WEBHOOK_URL` | 14:00 alert for the Laboratory Team Leader (falls back to admin webhook if empty) |
| `RD_TL_WEBHOOK_URL` | 14:00 alert for the R&D TL (falls back to admin webhook if empty) |
| `ADMIN_ALERT_FORMAT` | `adaptive` or `messagecard` |

### Backups

- Automatic: native SQL Server `.bak` at the configured nightly schedule
- Manual: Admin tab → **Sauvegarder la base**, or `npm run backup`
- Validate: `RESTORE VERIFYONLY FROM DISK = N'C:\path\backup.bak' WITH CHECKSUM`
- Restore through SSMS or `RESTORE DATABASE` into a temporary database before disaster recovery

---

## B) Build & publish the Windows installer

1. Edit [`desktop/config.defaults.json`](desktop/config.defaults.json): set `defaultServerUrl` to `http://YOUR_HOST_IP:3000`  
2. Edit [`desktop/package.json`](desktop/package.json) `build.publish` → your GitHub `owner` / `repo`  
3. Build:

```powershell
cd desktop
npm install
npm run build
```

Installer: `desktop/dist/RESENS Suivi Quotidien Setup 1.1.4.exe`

### Auto-update (GitHub Releases)

Preferred (avoids Fortinet on the office PC): push a tag `v1.1.4` and let **Actions → Release desktop** publish.

Local publish (needs network that can reach `api.github.com`):

```powershell
cd desktop
$env:GH_TOKEN="ghp_..."
.\publish-release.ps1
```

Installed apps check for updates on launch (tray → **Vérifier les mises à jour**).

---

## C) New machine setup

1. Install from the shared Setup link / Release  
2. Server URL is prefilled from `config.defaults.json` (change in Config if needed)  
3. Enable **Lancer au démarrage**  
4. Log in with name + role  

Status should show **En ligne**.

---

## Team leaders and visibility

Admin access is automatic for these roles:

- **TL Industrial, Process and Energy** → Process Engineer, Energy Engineer
- **Laboratory Team Leader** → Laboratory Technician, Laboratory Engineer
- **R&D TL** → R&D leader, R&D ENGINEER, Project Manager, Technical Designer, Costing Engineer, IT Developer

Each TL sees their own activities plus their team’s activities, can enable/disable only their own team members, and receives a separate 14:00 Teams alert when an active member has not entered an activity. Regular employees see only their own recap. The 08:30 reminder remains a general notification.

When an employee selects a collaborator while entering an activity, the same linked activity is created for both employees, including across teams. Either participant’s TL sees their team member’s copy, and edits remain synchronized across both copies.

---

## Development

```powershell
# Terminal 1
cd server && npm start

# Terminal 2
cd desktop && npm start
```

Use `http://localhost:3000` in Config.

---

## API overview

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/health` | Liveness |
| POST | `/api/login` | Register / update user |
| GET | `/api/collaborateurs` | List users |
| GET | `/api/team/users?caller=` | Users visible/manageable by caller |
| PATCH | `/api/collaborateurs/:nom` | TL sets Active for own team member |
| GET/POST | `/api/projets` | Projects |
| GET/POST/PUT/DELETE | `/api/entries` | Time entries (`caller` required for listing) |
| GET | `/api/check-today` | User logged today? |
| GET | `/api/missed-today?caller=` | Missing active members in caller’s team |
| POST | `/api/alerts/test` | Test caller TL’s team alert |
| POST | `/api/backup` | Manual backup (admin) |
| GET | `/api/roles` | Roles/tasks from the role matrix |

---

## Roles & tasks

Login roles (English only):

- Process Engineer  
- Energy Engineer  
- TL Industrial, Process and Energy  
- Laboratory Technician  
- Laboratory Engineer  
- Laboratory Team Leader  
- R&D ENGINEER  
- R&D leader  
- R&D TL  
- Project Manager  
- Technical Designer  
- Costing Engineer  
- IT Developer  

All 13 roles load from the Excel X-mark matrix. Source file: `server/data/role-task-matrix.xlsx`. Generated mapping: `server/data/role-matrix.js`.

```powershell
cd server
# Drop the latest matrix Excel as data/role-task-matrix.xlsx, then:
npm run import-excel
# Reload without full restart:
# POST http://localhost:3000/api/roles/reload
```
