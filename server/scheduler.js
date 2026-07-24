const cron = require('node-cron');
const fs = require('fs');
const path = require('path');
const { getDb } = require('./db');
const { runBackup } = require('./backup');
const { TEAM_DEFINITIONS, getTeamByAdminRole } = require('./teams');

const ALERT_STATE_PATH = path.join(__dirname, 'data', 'alert-state.json');

function loadAlertState() {
  try {
    return JSON.parse(fs.readFileSync(ALERT_STATE_PATH, 'utf8'));
  } catch {
    return {};
  }
}

function saveAlertState(patch) {
  const next = { ...loadAlertState(), ...patch };
  fs.mkdirSync(path.dirname(ALERT_STATE_PATH), { recursive: true });
  fs.writeFileSync(ALERT_STATE_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function postWebhook(webhookUrl, payload, label = 'Teams webhook') {
  const maxAttempts = Math.max(1, Number(process.env.ALERT_RETRY_ATTEMPTS || 3));
  const baseDelayMs = Math.max(200, Number(process.env.ALERT_RETRY_DELAY_MS || 2000));
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const bodyText = await response.text().catch(() => '');
      if (!response.ok) {
        throw new Error(`${label} HTTP ${response.status}: ${bodyText.slice(0, 300)}`);
      }
      if (attempt > 1) console.log(`${label} succeeded on attempt ${attempt}`);
      return { ok: true, status: response.status, attempts: attempt };
    } catch (err) {
      lastError = err;
      console.warn(`${label} attempt ${attempt}/${maxAttempts} failed:`, err.message);
      if (attempt < maxAttempts) await sleep(baseDelayMs * attempt);
    }
  }
  throw lastError;
}

function parseReminderCronMinutes(cronExpr) {
  // Supports "30 8 * * 1-5" → { hour: 8, minute: 30 }
  const parts = String(cronExpr || '30 8 * * 1-5').trim().split(/\s+/);
  if (parts.length < 2) return { hour: 8, minute: 30 };
  const minute = Number(parts[0]);
  const hour = Number(parts[1]);
  return {
    hour: Number.isFinite(hour) ? hour : 8,
    minute: Number.isFinite(minute) ? minute : 30
  };
}

function isPastReminderTime(now = new Date()) {
  const { hour, minute } = parseReminderCronMinutes(process.env.REMINDER_CRON);
  const mins = now.getHours() * 60 + now.getMinutes();
  return mins >= hour * 60 + minute;
}

function formatDateFr(iso) {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function isWeekend(dateStr) {
  const d = new Date(dateStr + 'T12:00:00');
  const day = d.getDay();
  return day === 0 || day === 6;
}

function buildTeamsPayload(missingUsers, today, teamName) {
  const formattedDate = formatDateFr(today);
  const namesList = missingUsers.map(u => `• **${u.nom}** (${u.poste})`).join('\n');
  const plainList = missingUsers.map(u => `• ${u.nom} (${u.poste})`).join('\n');
  const format = (process.env.ADMIN_ALERT_FORMAT || 'adaptive').toLowerCase();

  if (format === 'messagecard') {
    return {
      '@type': 'MessageCard',
      '@context': 'https://schema.org/extensions',
      summary: `RESENS — Saisies manquantes — ${teamName} (${formattedDate})`,
      themeColor: '0099CE',
      title: `RESENS — ${teamName} (${formattedDate})`,
      text: `Certains collaborateurs n'ont pas encore saisi d'activité aujourd'hui :\n\n${plainList}\n\nMerci de leur rappeler de compléter leur saisie.`
    };
  }

  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            {
              type: 'TextBlock',
              size: 'Medium',
              weight: 'Bolder',
              text: `RESENS — ${teamName} (${formattedDate})`,
              wrap: true,
              color: 'Accent'
            },
            {
              type: 'TextBlock',
              text: "Certains collaborateurs n'ont pas encore saisi d'activité aujourd'hui :",
              wrap: true,
              spacing: 'Medium'
            },
            {
              type: 'TextBlock',
              text: namesList || '_Aucun_',
              wrap: true
            },
            {
              type: 'TextBlock',
              text: 'Merci de leur rappeler de compléter leur saisie.',
              wrap: true,
              isSubtle: true,
              spacing: 'Medium'
            }
          ]
        }
      }
    ]
  };
}

async function getTeamMissingUsers(team, date) {
  const db = await getDb();
  const checkDate = date || new Date().toLocaleDateString('en-CA');
  const placeholders = team.memberRoles.map(() => '?').join(', ');
  const missingUsers = await db.all(`
    SELECT nom, poste, last_checkin_date FROM users
    WHERE active = 1
      AND poste IN (${placeholders})
      AND nom NOT IN (
        SELECT DISTINCT nom FROM entries WHERE date = ?
      )
    ORDER BY nom ASC
  `, [...team.memberRoles, checkDate]);
  return { checkDate, missingUsers };
}

async function sendTeamsAlert(missingUsers, today, team) {
  const teamWebhook = process.env[team.webhookEnv];
  const fallback = process.env.ADMIN_ALERT_WEBHOOK_URL;
  const webhookUrl = (teamWebhook && teamWebhook.trim()) || (fallback && fallback.trim()) || '';
  if (!webhookUrl) {
    const err = new Error(
      `${team.webhookEnv} is not set in server/.env (and no ADMIN_ALERT_WEBHOOK_URL fallback)`
    );
    err.code = 'NO_WEBHOOK';
    throw err;
  }
  if (!teamWebhook || !teamWebhook.trim()) {
    console.warn(
      `${team.webhookEnv} empty — sending ${team.name} alert via ADMIN_ALERT_WEBHOOK_URL fallback`
    );
  }

  const payload = buildTeamsPayload(missingUsers, today, team.name);
  const result = await postWebhook(webhookUrl, payload, `Teams alert (${team.name})`);
  return { ok: true, status: result.status, viaFallback: !(teamWebhook && teamWebhook.trim()) };
}

async function runTeamMissedCheckinAlert(adminRole, options = {}) {
  const team = getTeamByAdminRole(adminRole);
  if (!team) {
    const err = new Error('Ce poste ne gère aucune équipe.');
    err.code = 'NO_TEAM';
    throw err;
  }
  const { checkDate, missingUsers } = await getTeamMissingUsers(team, options.date);
  console.log(`Missed check-ins for ${team.name} on ${checkDate}: ${missingUsers.length}`);

  const skipWeekends = String(process.env.ALERT_SKIP_WEEKENDS || 'true').toLowerCase() === 'true';
  if (!options.force && skipWeekends && isWeekend(checkDate)) {
    console.log(`Weekend (${checkDate}) — Teams alert skipped.`);
    return { sent: false, reason: 'weekend', date: checkDate, team: team.name, users: [] };
  }

  if (missingUsers.length === 0 && !options.force) {
    console.log(`All active users in ${team.name} have logged entries for ${checkDate}.`);
    return { sent: false, reason: 'none_missing', date: checkDate, team: team.name, users: [] };
  }

  const usersToReport = missingUsers.length > 0
    ? missingUsers
    : [{ nom: '(test)', poste: 'Aucun manquant — message de test' }];

  await sendTeamsAlert(usersToReport, checkDate, team);
  console.log(`Microsoft Teams alert sent successfully for ${team.name}.`);
  return { sent: true, date: checkDate, team: team.name, users: usersToReport };
}

async function runMissedCheckinAlerts(options = {}) {
  const results = [];
  for (const team of TEAM_DEFINITIONS) {
    try {
      results.push(await runTeamMissedCheckinAlert(team.adminRole, options));
    } catch (err) {
      console.error(`Missed check-in alert failed for ${team.name}:`, err.message);
      results.push({
        sent: false,
        team: team.name,
        error: err.message,
        code: err.code || 'SEND_FAILED'
      });
    }
  }
  return results;
}

function buildMorningReminderPayload(today) {
  const formattedDate = formatDateFr(today);
  const format = (process.env.ADMIN_ALERT_FORMAT || 'adaptive').toLowerCase();
  const title = `RESENS — Morning reminder (${formattedDate})`;
  const body = 'Please open RESENS Suivi Quotidien, enter your activity for today, and submit it. Thank you.';

  if (format === 'messagecard') {
    return {
      '@type': 'MessageCard',
      '@context': 'https://schema.org/extensions',
      summary: title,
      themeColor: 'C94B4B',
      title,
      text: body
    };
  }

  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            {
              type: 'TextBlock',
              size: 'Medium',
              weight: 'Bolder',
              text: title,
              wrap: true,
              color: 'Attention'
            },
            {
              type: 'TextBlock',
              text: body,
              wrap: true,
              spacing: 'Medium'
            }
          ]
        }
      }
    ]
  };
}

function resolveMorningWebhook(options = {}) {
  // Team-scoped: TL reminds only their own channel
  if (options.adminRole) {
    const team = getTeamByAdminRole(options.adminRole);
    if (!team) {
      const err = new Error('Ce poste ne gère aucune équipe.');
      err.code = 'NO_TEAM';
      throw err;
    }
    const url = (process.env[team.webhookEnv] || '').trim();
    if (!url) {
      const err = new Error(`${team.webhookEnv} is not set in server/.env`);
      err.code = 'NO_WEBHOOK';
      throw err;
    }
    return { webhookUrl: url, label: `Morning reminder (${team.name})`, team };
  }

  // Scheduled / global: RESENS Admin only
  const webhookUrl = (process.env.ADMIN_ALERT_WEBHOOK_URL || '').trim();
  if (!webhookUrl) {
    const err = new Error('ADMIN_ALERT_WEBHOOK_URL is not set in server/.env');
    err.code = 'NO_WEBHOOK';
    throw err;
  }
  return { webhookUrl, label: 'Morning reminder (RESENS Admin)', team: null };
}

/**
 * Mon–Fri morning Teams reminder to enter & submit activity.
 * - Cron / catch-up → RESENS Admin only
 * - TL test button → that TL's team channel only
 */
async function runMorningReminder(options = {}) {
  const today = options.date || new Date().toLocaleDateString('en-CA');
  if (!options.force && isWeekend(today)) {
    console.log(`Weekend (${today}) — morning reminder skipped.`);
    return { sent: false, reason: 'weekend', date: today };
  }

  const teamScoped = !!options.adminRole;
  const state = loadAlertState();
  if (!options.force && !teamScoped && state.lastMorningReminder === today) {
    console.log(`Morning reminder already sent for ${today}.`);
    return { sent: false, reason: 'already_sent', date: today };
  }

  const { webhookUrl, label, team } = resolveMorningWebhook(options);
  await postWebhook(webhookUrl, buildMorningReminderPayload(today), label);

  if (!teamScoped) {
    saveAlertState({ lastMorningReminder: today, lastMorningReminderAt: new Date().toISOString() });
  }
  console.log(`${label} sent.`);
  return {
    sent: true,
    date: today,
    team: team ? team.name : 'RESENS Admin',
    scope: teamScoped ? 'team' : 'admin'
  };
}

/**
 * If the service starts after 08:30 on a weekday and today's reminder
 * was never sent, send it once (covers reboots / late service start).
 */
async function catchUpMorningReminder() {
  const enabled = String(process.env.REMINDER_CATCHUP || 'true').toLowerCase() !== 'false';
  if (!enabled) return { sent: false, reason: 'disabled' };

  const today = new Date().toLocaleDateString('en-CA');
  if (isWeekend(today)) return { sent: false, reason: 'weekend', date: today };
  if (!isPastReminderTime()) return { sent: false, reason: 'before_reminder_time', date: today };

  const state = loadAlertState();
  if (state.lastMorningReminder === today) {
    return { sent: false, reason: 'already_sent', date: today };
  }

  console.log('Catch-up: morning reminder not yet sent today — sending now...');
  try {
    return await runMorningReminder({ date: today });
  } catch (err) {
    if (err.code === 'NO_WEBHOOK') console.warn(err.message);
    else console.error('Morning reminder catch-up failed:', err);
    return { sent: false, reason: 'error', error: err.message, date: today };
  }
}

function startScheduler() {
  const cronTime = process.env.CRON_SCHEDULE || '0 14 * * *';
  const reminderCron = process.env.REMINDER_CRON || '30 8 * * 1-5'; // Mon–Fri 08:30
  const backupCron = process.env.BACKUP_CRON || '0 2 * * *';
  const webhookUrl = process.env.ADMIN_ALERT_WEBHOOK_URL;

  console.log(`Scheduler: Reminder="${reminderCron}" | Missed="${cronTime}" | Backup="${backupCron}" | Webhook=${webhookUrl ? 'configured' : 'NOT SET'} | CatchUp=${process.env.REMINDER_CATCHUP !== 'false'}`);

  // Morning reminder Mon–Fri 08:30 — ask everyone to submit
  cron.schedule(reminderCron, async () => {
    console.log('Running morning Teams reminder (enter & submit)...');
    try {
      await runMorningReminder();
    } catch (err) {
      if (err.code === 'NO_WEBHOOK') console.warn(err.message);
      else console.error('Morning reminder failed:', err);
    }
  });

  cron.schedule(cronTime, async () => {
    console.log('Running daily check-in verification job (Teams)...');
    await runMissedCheckinAlerts();
  });

  cron.schedule(backupCron, async () => {
    console.log('Running nightly SQL Server backup...');
    try {
      await runBackup();
    } catch (err) {
      console.error('Backup failed:', err);
    }
  });

  // Non-blocking catch-up shortly after process start
  setTimeout(() => {
    catchUpMorningReminder().catch(err => console.error('Catch-up error:', err));
  }, 5000);
}

module.exports = {
  startScheduler,
  runMissedCheckinAlerts,
  runTeamMissedCheckinAlert,
  runMorningReminder,
  catchUpMorningReminder,
  getTeamMissingUsers,
  sendTeamsAlert,
  buildTeamsPayload
};
