#!/usr/bin/env node
'use strict';
// Installs or updates DevFlow from its source code, with no installer .exe of ours: it uses the
// Electron of npm (signed by its publisher). Run it from the cloned folder:
//
//   Windows:     gh repo clone TechLins/devflow "$env:LOCALAPPDATA\DevFlow-src"; node "$env:LOCALAPPDATA\DevFlow-src\scripts\instalar.js"
//   Mac / Linux: gh repo clone TechLins/devflow ~/.devflow-src; node ~/.devflow-src/scripts/instalar.js
//
// Running it again updates to the latest version (tag v*). Options used by the app's "Atualizar agora":
//   --tag vX.Y.Z   that version instead of the latest one
//   --wait-pid N   waits for the running DevFlow to close first
//   --start        opens DevFlow at the end
// DEVFLOW_SHORTCUT_DIR puts the shortcuts in another folder (tests).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

const DIR = path.resolve(__dirname, '..');
const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

function say(text) { process.stdout.write(`${text}\n`); }
function fail(text) { process.stderr.write(`\nERRO: ${text}\n`); process.exit(1); }
function run(cmd, list, quiet) {
  const r = spawnSync(cmd, list, { cwd: DIR, encoding: 'utf8', shell: WIN && cmd === 'npm', stdio: quiet ? 'pipe' : 'inherit' });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

function sleep(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

// ---------- checks ----------
const major = Number(process.versions.node.split('.')[0]);
if (major < 20) fail(`O DevFlow precisa do Node.js 20 ou mais novo (este é ${process.versions.node}). Baixe em https://nodejs.org`);
if (!run('git', ['--version'], true).ok) fail('Git não encontrado. Instale em https://git-scm.com');
const gh = run('gh', ['auth', 'status'], true);
if (!gh.ok) say('Aviso: o GitHub CLI (gh) não está com login. Depois da instalação rode: gh auth login');
if (!fs.existsSync(path.join(DIR, '.git'))) fail(`${DIR} não é um clone do repositório do DevFlow.`);

const pid = Number(opt('--wait-pid'));
if (pid) {
  say('Esperando o DevFlow fechar...');
  for (let i = 0; i < 60 && alive(pid); i++) sleep(500);
}

// ---------- version ----------
say('Buscando as versões no GitHub...');
const fetch = run('git', ['fetch', '--tags', '--force', '--quiet', 'origin'], true);
if (!fetch.ok) fail(`Não deu para buscar no GitHub: ${fetch.err || fetch.out}`);
const tag = opt('--tag') || run('git', ['tag', '--list', 'v*', '--sort=-v:refname'], true).out.split(/\r?\n/)[0];
if (!tag) fail('Nenhuma versão (tag v*) encontrada no repositório.');
if (run('git', ['status', '--porcelain', '--untracked-files=no'], true).out) fail(`Há arquivos alterados em ${DIR}. Desfaça as alterações (git checkout -- .) e rode de novo.`);
const lockBefore = run('git', ['rev-parse', 'HEAD:package-lock.json'], true).out;
const sw = run('git', ['switch', '--detach', '--quiet', tag], true);
if (!sw.ok) fail(`Não deu para trocar para a ${tag}: ${sw.err}`);
say(`Versão ${tag.replace(/^v/, '')}.`);

// ---------- dependencies (Electron comes from npm) ----------
const lockAfter = run('git', ['rev-parse', 'HEAD:package-lock.json'], true).out;
const electronExe = WIN ? path.join(DIR, 'node_modules', 'electron', 'dist', 'electron.exe')
  : MAC ? path.join(DIR, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron')
    : path.join(DIR, 'node_modules', 'electron', 'dist', 'electron');
if (lockBefore !== lockAfter || !fs.existsSync(electronExe)) {
  say('Instalando as dependências (npm ci). Na primeira vez leva alguns minutos...');
  if (!run('npm', ['ci', '--no-audit', '--no-fund']).ok) fail('O npm ci falhou. Veja a mensagem acima.');
}
// npm 11 may skip install scripts: then download Electron with its own install script.
if (!fs.existsSync(electronExe) && fs.existsSync(path.join(DIR, 'node_modules', 'electron', 'install.js'))) {
  say('Baixando o Electron...');
  run(process.execPath, [path.join(DIR, 'node_modules', 'electron', 'install.js')]);
}
if (!fs.existsSync(electronExe)) fail('O Electron não foi instalado (node_modules/electron). Rode de novo.');

// ---------- shortcuts ----------
function shortcutsWindows() {
  const dirs = process.env.DEVFLOW_SHORTCUT_DIR ? [process.env.DEVFLOW_SHORTCUT_DIR]
    : [path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), path.join(os.homedir(), 'Desktop')];
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const ps = dirs.filter((d) => fs.existsSync(d)).map((d) => [
    `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${q(path.join(d, 'DevFlow.lnk'))})`,
    `$s.TargetPath = ${q(electronExe)}`, `$s.Arguments = ${q(`"${DIR}"`)}`, `$s.WorkingDirectory = ${q(DIR)}`,
    `$s.IconLocation = ${q(path.join(DIR, 'icons', 'icon.ico'))}`, `$s.Description = 'DevFlow'`, '$s.Save()',
  ].join('; ')).join('; ');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' });
  if (r.status !== 0) say(`Aviso: não deu para criar o atalho: ${(r.stderr || '').trim()}`);
  else say(`Atalho "DevFlow" criado em: ${dirs.join(' e ')}`);
}
function shortcutsLinux() {
  const d = process.env.DEVFLOW_SHORTCUT_DIR || path.join(os.homedir(), '.local', 'share', 'applications');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'devflow.desktop'), ['[Desktop Entry]', 'Type=Application', 'Name=DevFlow', 'Comment=Fluxo de branches com PR',
    `Exec="${electronExe}" "${DIR}"`, `Icon=${path.join(DIR, 'icons', 'icon.png')}`, 'Categories=Development;', 'Terminal=false', ''].join('\n'));
  say(`Atalho criado no menu de aplicativos (${d}).`);
}
function shortcutsMac() {
  const d = process.env.DEVFLOW_SHORTCUT_DIR || path.join(os.homedir(), 'Applications');
  fs.mkdirSync(d, { recursive: true });
  const file = path.join(d, 'DevFlow.command');
  fs.writeFileSync(file, `#!/bin/bash\n"${electronExe}" "${DIR}" >/dev/null 2>&1 &\n`);
  fs.chmodSync(file, 0o755);
  say(`Atalho criado: ${file} (abra pelo Finder ou arraste para o Dock).`);
}
if (WIN) shortcutsWindows(); else if (MAC) shortcutsMac(); else shortcutsLinux();

say(`\nPronto: DevFlow ${tag.replace(/^v/, '')} instalado em ${DIR}.`);
say('Para atualizar depois, use "Atualizar agora" no próprio DevFlow ou rode este script de novo.');

if (args.includes('--start')) {
  spawn(electronExe, [DIR], { cwd: DIR, detached: true, stdio: 'ignore' }).unref();
}
