'use strict';
// Update check and download against a stand-in for gh. Nothing reaches the network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-upd-'));
process.env.DEVFLOW_GH_SCRIPT = path.join(__dirname, 'fake-gh.js');
process.env.DEVFLOW_FAKE_RELEASE = path.join(tmp, 'release.json');
const updater = require('../core/updater');

const assets = ['DevFlow-Setup-0.5.1.exe', 'DevFlow-Setup-0.5.1.exe.blockmap', 'DevFlow-0.5.1-arm64.dmg', 'DevFlow-0.5.1-x64.dmg', 'DevFlow-0.5.1.AppImage', 'devflow_0.5.1_amd64.deb']
  .map((name) => ({ name, size: name.length }));
fs.writeFileSync(process.env.DEVFLOW_FAKE_RELEASE, JSON.stringify({ tagName: 'v0.5.1', body: 'Novidades', url: 'https://github.com/TechLins/devflow/releases/tag/v0.5.1', assets }));

test('compares versions', () => {
  assert.strictEqual(updater.newer('0.5.1', '0.5.0'), true);
  assert.strictEqual(updater.newer('0.10.0', '0.9.9'), true);
  assert.strictEqual(updater.newer('0.5.0', '0.5.0'), false);
  assert.strictEqual(updater.newer('0.4.9', '0.5.0'), false);
});

test('picks the installer of each system', () => {
  assert.strictEqual(updater.pickAsset(assets, 'win32', 'x64').name, 'DevFlow-Setup-0.5.1.exe');
  assert.strictEqual(updater.pickAsset(assets, 'darwin', 'arm64').name, 'DevFlow-0.5.1-arm64.dmg');
  assert.strictEqual(updater.pickAsset(assets, 'darwin', 'x64').name, 'DevFlow-0.5.1-x64.dmg');
  assert.strictEqual(updater.pickAsset(assets, 'linux', 'x64', '/home/dev/DevFlow.AppImage').kind, 'appimage');
  assert.strictEqual(updater.pickAsset(assets, 'linux', 'x64').name, 'devflow_0.5.1_amd64.deb');
  assert.strictEqual(updater.pickAsset([], 'win32', 'x64'), null);
});

test('finds the new version and downloads its installer', async () => {
  const info = await updater.check('TechLins/devflow', '0.5.0', { platform: 'win32', arch: 'x64' });
  assert.strictEqual(info.available, true);
  assert.strictEqual(info.latest, '0.5.1');
  assert.strictEqual(info.notes, 'Novidades');
  const file = await updater.download('TechLins/devflow', info);
  assert.strictEqual(path.basename(file), 'DevFlow-Setup-0.5.1.exe');
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
  const same = await updater.check('TechLins/devflow', '0.5.1', { platform: 'win32', arch: 'x64' });
  assert.strictEqual(same.available, false);
});

test('reports when GitHub cannot answer', async () => {
  const saved = process.env.DEVFLOW_FAKE_RELEASE;
  delete process.env.DEVFLOW_FAKE_RELEASE;
  const info = await updater.check('TechLins/devflow', '0.5.0');
  process.env.DEVFLOW_FAKE_RELEASE = saved;
  assert.match(info.error, /release not found/);
  assert.ok(!info.available);
});
