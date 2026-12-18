'use strict';
// Updates from the Releases of the DevFlow repository, through the gh login the dev already has
// (the repository is private: no extra token). Finds the newest release, picks the installer of
// this system, downloads it and hands it to the system installer.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { gh, ghJson, why } = require('./run');

// "v0.4.10" -> [0, 4, 10]
function parse(v) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(v || ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function newer(a, b) {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) { if (x[i] !== y[i]) return x[i] > y[i]; }
  return false;
}

// The installer of this system among the release files.
// kind: 'nsis' (Windows), 'dmg' (macOS), 'appimage' or 'deb' (Linux).
function pickAsset(assets, platform, arch, appImage) {
  const names = (assets || []).map((a) => (typeof a === 'string' ? { name: a } : a));
  const find = (re) => names.find((a) => re.test(a.name));
  if (platform === 'win32') { const a = find(/Setup-[\d.]+\.exe$/i); return a ? { ...a, kind: 'nsis' } : null; }
  if (platform === 'darwin') {
    const a = find(new RegExp(`-${arch === 'arm64' ? 'arm64' : 'x64'}\\.dmg$`, 'i')) || find(/\.dmg$/i);
    return a ? { ...a, kind: 'dmg' } : null;
  }
  if (platform === 'linux') {
    if (appImage) { const a = find(/\.AppImage$/i); if (a) return { ...a, kind: 'appimage' }; }
    const a = find(arch === 'arm64' ? /_arm64\.deb$/i : /_amd64\.deb$/i);
    return a ? { ...a, kind: 'deb' } : null;
  }
  return null;
}

// Looks at the latest release. Never throws: returns { error } when gh can't answer.
async function check(repo, current, env = {}) {
  const platform = env.platform || process.platform;
  const arch = env.arch || process.arch;
  const r = await gh(['release', 'view', '--repo', repo, '--json', 'tagName,name,body,url,publishedAt,assets']);
  if (!r.ok) return { current, error: why(r, 'Não deu para ver as versões no GitHub.') };
  let rel;
  try { rel = JSON.parse(r.stdout); } catch { return { current, error: 'Resposta inesperada do GitHub.' }; }
  const latest = String(rel.tagName || '').replace(/^v/, '');
  const asset = pickAsset(rel.assets, platform, arch, env.appImage);
  return {
    current, latest, tag: rel.tagName, url: rel.url, notes: String(rel.body || '').trim(), publishedAt: rel.publishedAt,
    available: newer(latest, current), asset,
  };
}

// Downloads the installer of the release into a new temporary folder and returns its path.
async function download(repo, info) {
  if (!info || !info.tag || !info.asset) throw new Error('Não há instalador desta versão para o seu sistema.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-update-'));
  const r = await gh(['release', 'download', info.tag, '--repo', repo, '--pattern', info.asset.name, '--dir', dir, '--clobber']);
  const file = path.join(dir, info.asset.name);
  if (!r.ok || !fs.existsSync(file)) throw new Error(why(r, 'O download da atualização falhou.'));
  if (info.asset.size && fs.statSync(file).size !== info.asset.size) throw new Error('O arquivo baixado veio incompleto. Tente de novo.');
  return file;
}

module.exports = { parse, newer, pickAsset, check, download };
