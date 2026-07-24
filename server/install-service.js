/**
 * Install RESENS Time Tracker API as a Windows service (starts on boot).
 * Run as Administrator: npm run service:install
 *
 * After install, also run: npm run service:ensure
 * (delayed auto-start, restart-on-failure, firewall TCP 3000)
 */
const path = require('path');
const { spawnSync } = require('child_process');
const Service = require('node-windows').Service;

const scriptPath = path.join(__dirname, 'server.js');

const svc = new Service({
  name: 'RESENS Time Tracker',
  description: 'RESENS Suivi Quotidien — central API + SQL Server + Teams alerts',
  script: scriptPath,
  workingDirectory: __dirname,
  // Keep the service alive if node crashes
  wait: 2,
  grow: 0.5,
  maxRestarts: 10,
  dependencies: ['MSSQL$SQLEXPRESS'],
  nodeOptions: [],
  env: [
    {
      name: 'NODE_ENV',
      value: process.env.NODE_ENV || 'production'
    }
  ]
});

function runEnsureScript() {
  const ps1 = path.join(__dirname, 'ensure-service.ps1');
  console.log('Configuring recovery / firewall via ensure-service.ps1 ...');
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1],
    { stdio: 'inherit', cwd: __dirname }
  );
  if (result.status !== 0) {
    console.warn('ensure-service.ps1 exited with code', result.status);
    console.warn('Run as Administrator: npm run service:ensure');
  }
}

svc.on('install', () => {
  console.log('Service installed. Starting...');
  svc.start();
});

svc.on('alreadyinstalled', () => {
  console.log('Service is already installed.');
  runEnsureScript();
});

svc.on('start', () => {
  console.log('RESENS Time Tracker service started.');
  runEnsureScript();
  console.log('Health: http://localhost:3000/api/health');
});

svc.on('error', (err) => {
  console.error('Service error:', err);
});

console.log('Installing Windows service for:', scriptPath);
console.log('(Run this terminal as Administrator)');
svc.install();
