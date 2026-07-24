/**
 * Restart the RESENS Time Tracker Windows service.
 * Run as Administrator: npm run service:restart
 */
const path = require('path');
const Service = require('node-windows').Service;

const svc = new Service({
  name: 'RESENS Time Tracker',
  script: path.join(__dirname, 'server.js'),
  workingDirectory: __dirname
});

svc.on('stop', () => {
  console.log('Service stopped. Starting again...');
  svc.start();
});

svc.on('start', () => {
  console.log('Service restarted.');
});

svc.on('error', (err) => {
  console.error('Service error:', err);
  console.log('If not installed yet, run: npm run service:install');
});

console.log('Restarting RESENS Time Tracker service...');
svc.stop();
