/**
 * Uninstall the RESENS Time Tracker Windows service.
 * Run as Administrator: npm run service:uninstall
 */
const path = require('path');
const Service = require('node-windows').Service;

const svc = new Service({
  name: 'RESENS Time Tracker',
  script: path.join(__dirname, 'server.js'),
  workingDirectory: __dirname
});

svc.on('uninstall', () => {
  console.log('Service uninstalled.');
});

svc.on('error', (err) => {
  console.error('Service error:', err);
});

console.log('Uninstalling RESENS Time Tracker service...');
svc.uninstall();
