document.addEventListener('DOMContentLoaded', async () => {
  const serverUrlInput = document.getElementById('serverUrl');
  const checkinTimeInput = document.getElementById('checkinTime');
  const rempromptTimeInput = document.getElementById('repromptTime');
  const autostartCheckbox = document.getElementById('autostart');
  const msgDiv = document.getElementById('settingsMsg');
  const btnSave = document.getElementById('btnSave');
  const btnCancel = document.getElementById('btnCancel');

  try {
    const settings = await window.api.getSettings();
    serverUrlInput.value = settings.serverUrl || '';
    checkinTimeInput.value = settings.checkinTime || '08:30';
    rempromptTimeInput.value = settings.repromptTime || '17:30';

    const isAutostart = await window.api.getAutostart();
    autostartCheckbox.checked = isAutostart;
  } catch (err) {
    console.error('Failed to load settings:', err);
  }

  btnCancel.addEventListener('click', () => {
    window.api.closeSettingsDialog();
  });

  btnSave.addEventListener('click', async () => {
    let serverUrl = serverUrlInput.value.trim();
    const checkinTime = checkinTimeInput.value || '08:30';
    const rempromptTime = rempromptTimeInput.value || '17:30';
    const autostart = autostartCheckbox.checked;

    if (!serverUrl) {
      msgDiv.className = 'msg err';
      msgDiv.textContent = "L'adresse du serveur central est requise.";
      return;
    }

    if (!/^https?:\/\//i.test(serverUrl)) {
      serverUrl = 'http://' + serverUrl;
    }

    try {
      await window.api.saveSettings({ serverUrl, checkinTime, rempromptTime });
      await window.api.setAutostart(autostart);

      msgDiv.className = 'msg ok';
      msgDiv.textContent = 'Configuration enregistree avec succes.';

      setTimeout(() => {
        window.api.closeSettingsDialog();
      }, 1000);
    } catch (err) {
      msgDiv.className = 'msg err';
      msgDiv.textContent = "Une erreur est survenue lors de l'enregistrement.";
      console.error(err);
    }
  });
});

