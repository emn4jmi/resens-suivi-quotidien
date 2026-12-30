const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, dialog, nativeImage, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');

// Set by the Windows 7 build (electron-builder-win7.config.js → extraMetadata).
const IS_WIN7_BUILD = (() => {
  try { return !!require('./package.json').win7Build; } catch (_) { return false; }
})();

// Minimal JSON GET that works on Electron 22 (Node 16, no global fetch).
function getJson(url) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https:') ? https : http;
    const req = client.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(`Server returned HTTP ${res.statusCode}`));
        }
        try { resolve(JSON.parse(body)); } catch (err) { reject(err); }
      });
    });
    req.setTimeout(15000, () => req.destroy(new Error('Request timed out')));
    req.on('error', reject);
  });
}

let mainWindow = null;
let settingsWindow = null;
let tray = null;
let notificationTimer = null;
let checkinPending = false;

const iconNormalPath = path.join(__dirname, 'assets', 'icon.png');
const iconPendingPath = path.join(__dirname, 'assets', 'icon-pending.png');
const badgeOverlayPath = path.join(__dirname, 'assets', 'badge-overlay.png');

function setCheckinPending(pending) {
  checkinPending = !!pending;

  if (mainWindow && !mainWindow.isDestroyed()) {
    if (checkinPending && fs.existsSync(badgeOverlayPath)) {
      mainWindow.setOverlayIcon(
        nativeImage.createFromPath(badgeOverlayPath),
        'Saisie d\'activité requise aujourd\'hui'
      );
    } else {
      mainWindow.setOverlayIcon(null, '');
    }
  }

  if (tray) {
    const iconPath = checkinPending && fs.existsSync(iconPendingPath)
      ? iconPendingPath
      : iconNormalPath;
    tray.setImage(iconPath);
    tray.setToolTip(
      checkinPending
        ? 'RESENS — Saisie requise aujourd\'hui'
        : 'RESENS — Time Sheet'
    );
  }
}

const settingsPath = path.join(app.getPath('userData'), 'settings.json');
const defaultsPath = path.join(__dirname, 'config.defaults.json');

function loadAppDefaults() {
  try {
    if (fs.existsSync(defaultsPath)) {
      return JSON.parse(fs.readFileSync(defaultsPath, 'utf8'));
    }
  } catch (err) {
    console.error('Error reading config.defaults.json:', err);
  }
  return { defaultServerUrl: 'http://192.168.1.60:3000' };
}

function defaultSettings() {
  const defaults = loadAppDefaults();
  return {
    serverUrl: defaults.defaultServerUrl || '',
    checkinTime: '08:30',
    rempromptTime: '17:30',
    user: null,
    lastNotificationDate: '',
    notificationCountToday: 0
  };
}

function readSettings() {
  try {
    if (fs.existsSync(settingsPath)) {
      const data = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      const merged = Object.assign(defaultSettings(), data);
      // Prefill empty serverUrl from baked defaults (first run / migration)
      if (!merged.serverUrl) {
        const defaults = loadAppDefaults();
        if (defaults.defaultServerUrl) {
          merged.serverUrl = defaults.defaultServerUrl;
        }
      }
      return merged;
    }
  } catch (err) {
    console.error('Error reading settings:', err);
  }
  return defaultSettings();
}

function writeSettings(settings) {
  try {
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8');
  } catch (err) {
    console.error('Error writing settings:', err);
  }
}

function createMainWindow() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  mainWindow = new BrowserWindow({
    width: Math.min(1360, width),
    height: Math.min(840, height),
    minWidth: 700,
    minHeight: 600,
    title: 'RESENS — Time Sheet',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile('index.html');

  mainWindow.once('ready-to-show', () => {
    setCheckinPending(checkinPending);
  });

  mainWindow.on('close', (event) => {
    if (!app.isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
    return false;
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function createSettingsWindow() {
  if (settingsWindow) {
    settingsWindow.focus();
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 480,
    height: 540,
    resizable: false,
    minimizable: false,
    title: 'Configuration',
    parent: mainWindow || undefined,
    modal: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  settingsWindow.loadFile('settings.html');

  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

function createTray() {
  tray = new Tray(iconNormalPath);
  tray.setToolTip('RESENS — Time Sheet');
  updateTrayMenu();
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
  setCheckinPending(checkinPending);
}

function updateTrayMenu() {
  if (!tray) return;

  const isAutostart = app.getLoginItemSettings().openAtLogin;

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Ouvrir RESENS Suivi',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        } else {
          createMainWindow();
        }
      }
    },
    {
      label: 'Configuration',
      click: () => createSettingsWindow()
    },
    {
      label: 'Vérifier les mises à jour',
      click: () => checkForUpdates(true)
    },
    {
      label: 'Lancer au démarrage',
      type: 'checkbox',
      checked: isAutostart,
      click: (menuItem) => {
        app.setLoginItemSettings({
          openAtLogin: menuItem.checked,
          path: app.getPath('exe')
        });
        updateTrayMenu();
      }
    },
    { type: 'separator' },
    {
      label: 'Quitter',
      click: () => {
        app.isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
}

function isPastTime(now, timeStr) {
  const [h, m] = (timeStr || '16:00').split(':').map(Number);
  const minutes = now.getHours() * 60 + now.getMinutes();
  return minutes >= (h * 60 + (m || 0));
}

function showCheckinNotification() {
  if (!Notification.isSupported()) return;

  const notification = new Notification({
    title: "RESENS — Rappel d'activité",
    body: "Vous n'avez pas encore saisi votre activité aujourd'hui.",
    icon: path.join(__dirname, 'assets', 'icon.png')
  });

  notification.show();
  notification.on('click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    } else {
      createMainWindow();
    }
  });
}

async function checkDailyCheckin() {
  const settings = readSettings();
  if (!settings.serverUrl || !settings.user || !settings.user.nom) {
    setCheckinPending(false);
    return;
  }

  const now = new Date();
  const todayStr = now.toLocaleDateString('en-CA');

  if (settings.lastNotificationDate !== todayStr) {
    settings.notificationCountToday = 0;
    settings.lastNotificationDate = todayStr;
    writeSettings(settings);
  }

  try {
    const url = `${settings.serverUrl.replace(/\/$/, '')}/api/check-today?nom=${encodeURIComponent(settings.user.nom)}&date=${todayStr}`;
    const data = await getJson(url);

    setCheckinPending(!data.hasEntries);

    if (data.hasEntries) return;
    if (!isPastTime(now, settings.checkinTime)) return;

    let count = settings.notificationCountToday || 0;

    if (count < 1) {
      showCheckinNotification();
      settings.notificationCountToday = 1;
      settings.lastNotificationDate = todayStr;
      writeSettings(settings);
      return;
    }

    if (count < 2 && isPastTime(now, settings.repromptTime || '17:30')) {
      showCheckinNotification();
      settings.notificationCountToday = 2;
      settings.lastNotificationDate = todayStr;
      writeSettings(settings);
    }
  } catch (err) {
    console.error('Error verifying daily check-in:', err);
  }
}

function startNotificationLoop() {
  if (notificationTimer) clearInterval(notificationTimer);
  checkDailyCheckin();
  notificationTimer = setInterval(checkDailyCheckin, 15 * 60 * 1000);
}

function setupAutoUpdater() {
  if (!app.isPackaged) {
    console.log('Auto-update skipped in development.');
    return;
  }

  try {
    const { autoUpdater } = require('electron-updater');
    if (IS_WIN7_BUILD) {
      // Only ever update from win7.yml so Windows 7 PCs never receive the Electron 31 build.
      autoUpdater.channel = 'win7';
      autoUpdater.allowDowngrade = false; // setting channel turns this on
    }
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on('update-available', (info) => {
      console.log('Update available:', info.version);
    });

    autoUpdater.on('update-downloaded', (info) => {
      dialog.showMessageBox({
        type: 'info',
        title: 'Mise à jour RESENS',
        message: `La version ${info.version} a été téléchargée.`,
        detail: 'L\'application se mettra à jour au prochain redémarrage. Redémarrer maintenant ?',
        buttons: ['Redémarrer maintenant', 'Plus tard']
      }).then((result) => {
        if (result.response === 0) {
          app.isQuitting = true;
          autoUpdater.quitAndInstall();
        }
      });
    });

    autoUpdater.on('error', (err) => {
      console.error('Auto-updater error:', err);
    });

    autoUpdater.checkForUpdates().catch((err) => {
      console.error('checkForUpdates failed:', err);
    });
  } catch (err) {
    console.error('Could not initialize electron-updater:', err);
  }
}

function checkForUpdates(manual) {
  if (!app.isPackaged) {
    if (manual) {
      dialog.showMessageBox({
        type: 'info',
        title: 'Mises à jour',
        message: 'Les mises à jour automatiques sont disponibles uniquement dans la version installée.'
      });
    }
    return;
  }

  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.checkForUpdates().then((result) => {
      const info = result?.updateInfo;
      const remote = info?.version;
      const current = app.getVersion();
      if (manual) {
        if (!remote || remote === current) {
          dialog.showMessageBox({
            type: 'info',
            title: 'Mises à jour',
            message: 'Vous êtes à jour.',
            detail: `Version actuelle : ${current}`
          });
        } else {
          dialog.showMessageBox({
            type: 'info',
            title: 'Mises à jour',
            message: `Nouvelle version disponible : ${remote}`,
            detail: 'Téléchargement en cours… Vous serez prévenu quand elle sera prête.'
          });
        }
      }
    }).catch((err) => {
      if (manual) {
        dialog.showErrorBox('Mises à jour', err.message || String(err));
      }
    });
  } catch (err) {
    if (manual) dialog.showErrorBox('Mises à jour', err.message || String(err));
  }
}

app.whenReady().then(() => {
  const assetsDir = path.join(__dirname, 'assets');
  if (!fs.existsSync(assetsDir)) {
    fs.mkdirSync(assetsDir, { recursive: true });
  }

  // Persist default server URL on first launch
  const settings = readSettings();
  if (!fs.existsSync(settingsPath)) {
    writeSettings(settings);
  } else if (!settings.serverUrl) {
    const defaults = loadAppDefaults();
    if (defaults.defaultServerUrl) {
      settings.serverUrl = defaults.defaultServerUrl;
      writeSettings(settings);
    }
  }

  createTray();

  if (!settings.serverUrl) {
    createMainWindow();
    mainWindow.hide();
    createSettingsWindow();
  } else {
    createMainWindow();
  }

  startNotificationLoop();
  setupAutoUpdater();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && app.isQuitting) {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createMainWindow();
  }
});

ipcMain.handle('get-settings', () => readSettings());

ipcMain.handle('save-settings', (event, newSettings) => {
  const settings = readSettings();
  const updated = Object.assign({}, settings, newSettings);
  writeSettings(updated);
  updateTrayMenu();

  if (mainWindow) {
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  }

  checkDailyCheckin();
  return { success: true };
});

ipcMain.handle('get-app-version', () => app.getVersion());

ipcMain.on('open-settings-dialog', () => createSettingsWindow());

ipcMain.on('close-settings-dialog', () => {
  if (settingsWindow) settingsWindow.close();
});

ipcMain.handle('get-autostart', () => app.getLoginItemSettings().openAtLogin);

ipcMain.handle('set-autostart', (event, enabled) => {
  app.setLoginItemSettings({
    openAtLogin: enabled,
    path: app.getPath('exe')
  });
  updateTrayMenu();
  return app.getLoginItemSettings().openAtLogin;
});

ipcMain.handle('check-for-updates', () => {
  checkForUpdates(true);
  return { ok: true };
});

ipcMain.handle('set-checkin-pending', (event, pending) => {
  setCheckinPending(pending);
  return { ok: true };
});
