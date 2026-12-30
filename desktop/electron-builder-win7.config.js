// Windows 7 / 8 build: Electron 22 is the last release that runs on them.
// Usage: npm run build:win7   (or npm run publish:win7)
const base = require('./package.json').build;

module.exports = {
  ...base,
  electronVersion: '22.3.27',
  extraMetadata: { win7Build: true },
  directories: { ...base.directories, output: 'dist-win7' },
  win: {
    ...base.win,
    // One installer containing both 64-bit and 32-bit; it picks the right one.
    target: [{ target: 'nsis', arch: ['x64', 'ia32'] }]
  },
  nsis: {
    ...base.nsis,
    artifactName: 'RESENS Time Sheet Setup ${version} (Windows 7).${ext}'
  },
  // Publishes win7.yml (instead of latest.yml) so the Win7 app only updates to Win7 builds.
  publish: base.publish.map((p) => ({ ...p, channel: 'win7' }))
};
