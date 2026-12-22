'use strict';
// DevFlow: Git flow with pull requests for the team's developers (Windows, macOS, Linux).

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { app, BrowserWindow, Tray, Menu, Notification, nativeImage, shell, ipcMain, dialog, safeStorage } = require('electron');

// Apps opened from the Dock or a launcher don't get the shell PATH: add the usual places of git and gh.
if (process.platform !== 'win32') {
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/snap/bin'];
  process.env.PATH = [...new Set([...(process.env.PATH || '').split(':'), ...extra])].filter(Boolean).join(':');
}

const config = require('./core/config');
const flow = require('./core/flow');
const repos = require('./core/repos');
const inbox = require('./core/inbox');
const github = require('./core/github');
const updater = require('./core/updater');
const jira = require('./core/jira');
const ai = require('./core/ai');
const dash = require('./core/dash');
const sync = require('./core/sync');
const secret = require('./core/secret');

// Where the new versions are published (Releases). Read through the dev's gh login.
const UPDATE_REPO = require('./package.json').updateRepo || 'TechLins/devflow';
const UPDATE_EVERY_MS = 4 * 60 * 60 * 1000;
// Installed from the source code (scripts/instalar.js): updates with git + npm instead of an installer.
const FROM_SOURCE = !app.isPackaged && fs.existsSync(path.join(__dirname, '.git'));

const ICONS = path.join(__dirname, 'icons');
const icon = (name) => nativeImage.createFromPath(path.join(ICONS, name));
const cfgDir = () => process.env.DEVFLOW_CONFIG_DIR || app.getPath('userData');
// The app is exclusive to the company's GitHub organization: repositories and PRs of other owners are not shown.
const ORG = require('./package.json').githubOrg || 'TechLins';
const cfg = () => ({ ...config.read(cfgDir()), org: ORG });
// Optional: the dev's Jira e-mail and API token, encrypted by the system. Without it the app works the same.
const jiraAuth = secret.create(cfgDir, safeStorage);

let win = null;
let tray = null;
let quitting = false;
let box = null;
let seen = null; // ids already notified; null until the first check
let timer = null;
let upd = null; // last update check
let updNotified = '';

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => show());
  app.whenReady().then(start);
}

function openExternal(url) {
  if (/^https:\/\//i.test(String(url))) shell.openExternal(url);
}

function show(view) {
  if (!win) createWindow();
  if (view) win.webContents.send('nav', view);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 820, minWidth: 900, minHeight: 600, show: false, title: 'DevFlow',
    icon: path.join(ICONS, 'icon.png'), autoHideMenuBar: true, backgroundColor: '#0d1117',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (ev, url) => { if (!url.startsWith('file:')) { ev.preventDefault(); openExternal(url); } });
  win.on('close', (ev) => { if (!quitting) { ev.preventDefault(); win.hide(); } });
  win.on('closed', () => { win = null; });
  win.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) win.show(); });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function start() {
  if (process.platform === 'win32') app.setAppUserModelId('com.techlins.devflow');
  if (process.platform === 'darwin' && app.dock) app.dock.setIcon(icon('icon.png'));
  tray = new Tray(icon('tray.png'));
  tray.setToolTip('DevFlow');
  tray.on('click', () => show());
  buildMenu();
  createWindow();
  schedule();
  setTimeout(checkUpdate, 15000);
  setInterval(checkUpdate, UPDATE_EVERY_MS);
  setTimeout(autoSync, 60000);
  setInterval(autoSync, SYNC_EVERY_MS);
}

// ---------- devops: main into develop ----------
// Only for who may (admin/maintain, or the devops team of Configurações). Permissions are read once per session.

const SYNC_EVERY_MS = 10 * 60 * 1000;
const syncCan = new Map();
const syncFailed = new Map(); // dir -> what already failed (one notification per problem)
let syncBusy = false;

async function syncRepos() {
  const c = cfg();
  const list = (await repos.scan(c.folders, c)).filter((r) => !r.error);
  const ok = await Promise.all(list.map(async (r) => {
    const key = `${c.devopsTeam || ''}|${r.full}`;
    if (!syncCan.has(key)) syncCan.set(key, await sync.canSync(r.full, c).catch(() => false));
    return syncCan.get(key);
  }));
  return list.filter((_r, i) => ok[i]);
}

function notify(title, body) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: path.join(ICONS, 'icon.png') });
  n.on('click', () => { show(); if (win) win.webContents.send('nav', 'home'); });
  n.show();
}

async function syncOne(dir, opts) {
  const r = await sync.mergeMainIntoDevelop(dir, cfg(), opts);
  syncFailed.delete(dir);
  return r;
}

// PRs marked "levar para a develop quando tiver merge". Runs in the inbox cycle; no request when nothing is marked.
let watchBusy = false;
async function watchTick() {
  const list = cfg().syncWatch;
  if (!list.length || watchBusy) return;
  watchBusy = true;
  try {
    const repos = await syncRepos();
    for (const w of list) {
      if (!repos.some((r) => r.full === w.repo)) continue;
      let res;
      try { res = await sync.watchStep(w, repos, cfg()); } catch { continue; }
      if (res.state === 'open') continue;
      const rest = cfg().syncWatch.filter((x) => !(x.repo === w.repo && x.number === w.number));
      config.write(cfgDir(), { syncWatch: rest });
      if (res.state === 'closed') { notify(`${w.branch}: PR fechado sem merge`, 'A marcação para levar à develop foi retirada.'); continue; }
      const ok = res.results.filter((x) => x.ok).map((x) => x.name);
      const bad = res.results.filter((x) => !x.ok);
      notify(bad.length ? `${w.branch}: develop com problema em ${bad.length} repositório(s)` : `${w.branch} levada para a develop`,
        [ok.length ? `Feito: ${ok.join(', ')}.` : '', ...bad.map((x) => `${x.name}: ${x.msg}`), !res.results.length ? 'Já estava na develop.' : ''].filter(Boolean).join('\n'));
      lastWatch.set(`${w.repo}#${w.number}`, res);
    }
  } finally {
    watchBusy = false;
    if (win) win.webContents.send('sync', null);
  }
}
const lastWatch = new Map();

// Automatic mode (off by default): after a hotfix/ or release/ enters main, merges it into develop and notifies.
async function autoSync() {
  if (!cfg().autoSync || syncBusy) return;
  syncBusy = true;
  try {
    for (const r of await syncRepos()) {
      let p;
      try { p = await sync.pending(r.dir, cfg()); } catch { continue; }
      if (!p.ahead || !p.fromHotfixOrRelease) continue;
      const what = `${p.ahead}:${p.items.map((x) => x.branch).join(',')}`;
      if (syncFailed.get(r.dir) === what) continue;
      try {
        // Up to the newest hotfix/release merged into main (the older ones come along).
        const last = p.items[p.items.length - 1];
        const res = await syncOne(r.dir, { sha: last.sha, branch: last.branch });
        notify(`${r.name}: main levada para a develop`, res.note);
      } catch (e) {
        syncFailed.set(r.dir, what);
        notify(`${r.name}: não deu para levar a main para a develop`, e.message);
      }
    }
  } finally {
    syncBusy = false;
    if (win) win.webContents.send('sync', null);
  }
}

// ---------- updates ----------

async function checkUpdate() {
  upd = { ...(await updater.check(UPDATE_REPO, app.getVersion(), { appImage: process.env.APPIMAGE })), packaged: app.isPackaged, source: FROM_SOURCE, at: new Date().toISOString() };
  if (upd.available && updNotified !== upd.latest && Notification.isSupported()) {
    updNotified = upd.latest;
    const n = new Notification({ title: `DevFlow ${upd.latest} disponível`, body: 'Abra o DevFlow e clique em "Atualizar agora".', icon: path.join(ICONS, 'icon.png') });
    n.on('click', () => show());
    n.show();
  }
  if (win) win.webContents.send('update', upd);
  buildMenu();
  return upd;
}

// Downloads the installer of this system and runs it. Windows: silent install over the current one,
// then the installer opens the new version. macOS: opens the .dmg. Linux: replaces the AppImage.
async function installUpdate() {
  if (!app.isPackaged && !FROM_SOURCE) throw new Error('Este DevFlow roda pelo código: para atualizar, use git pull e npm install.');
  const info = upd && upd.available ? upd : await checkUpdate();
  if (info.error) throw new Error(info.error);
  if (!info.available) throw new Error('Você já está na versão mais nova.');
  if (FROM_SOURCE) {
    // The install script waits for this window to close, moves to the new tag, runs npm ci if needed and opens it again.
    const child = spawn('node', [path.join(__dirname, 'scripts', 'instalar.js'), '--tag', info.tag, '--wait-pid', String(process.pid), '--start'],
      { cwd: __dirname, detached: true, stdio: 'ignore', windowsHide: true });
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', () => reject(new Error('Não encontrei o Node.js para atualizar. Instale em https://nodejs.org'))); });
    child.unref();
    setTimeout(() => { quitting = true; app.quit(); }, 800);
    return { done: 'installing', note: `Atualizando para a ${info.latest}. O DevFlow abre de novo sozinho.` };
  }
  const file = await updater.download(UPDATE_REPO, info);
  const kind = info.asset.kind;
  if (kind === 'nsis') {
    spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => { quitting = true; app.quit(); }, 800);
    return { done: 'installing', note: `Instalando o DevFlow ${info.latest}. Ele abre sozinho em alguns segundos.` };
  }
  if (kind === 'dmg') {
    await shell.openPath(file);
    return { done: 'opened', note: 'Arraste o DevFlow para Aplicativos, substituindo o antigo, e abra de novo.' };
  }
  if (kind === 'appimage' && process.env.APPIMAGE) {
    const target = process.env.APPIMAGE;
    const tmp = `${target}.new`;
    fs.copyFileSync(file, tmp);
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, target);
    setTimeout(() => { app.relaunch({ execPath: target }); quitting = true; app.exit(0); }, 300);
    return { done: 'restarting', note: `Atualizado para ${info.latest}. Abrindo de novo...` };
  }
  shell.showItemInFolder(file);
  return { done: 'manual', command: `sudo apt install "${file}"`, note: 'Rode no terminal o comando abaixo e abra o DevFlow de novo.' };
}

function schedule() {
  clearInterval(timer);
  check();
  timer = setInterval(check, cfg().checkEveryMin * 60 * 1000);
}

// ---------- pull requests waiting for review ----------

async function check() {
  try {
    const fresh = await inbox.getInbox(ORG);
    const ids = new Set(fresh.toReview.map((p) => p.id));
    if (seen && cfg().notify && Notification.isSupported()) {
      const added = fresh.toReview.filter((p) => !seen.has(p.id));
      for (const p of added.slice(0, 3)) {
        const n = new Notification({ title: `PR para você revisar: ${p.repoName}#${p.number}`, body: `${p.title}${p.author ? ` (@${p.author})` : ''}`, icon: path.join(ICONS, 'icon.png') });
        n.on('click', () => openExternal(p.url));
        n.show();
      }
      if (added.length > 3) new Notification({ title: `${added.length} PRs esperando sua revisão`, body: 'Abra o DevFlow para ver todos.' }).show();
    }
    seen = ids;
    box = fresh;
    watchTick();
  } catch (err) {
    box = box ? { ...box, error: err.message } : { error: err.message, toReview: [], mine: [], count: 0 };
  }
  updateCount();
  buildMenu();
  if (win) win.webContents.send('inbox', box);
  return box;
}

function updateCount() {
  const n = box && box.count ? box.count : 0;
  tray.setImage(icon(n ? 'tray-alert.png' : 'tray.png'));
  tray.setToolTip(n ? `DevFlow: ${n} PR(s) para revisar` : 'DevFlow');
  if (process.platform === 'darwin') tray.setTitle(n ? String(n) : '');
  app.setBadgeCount(n);
  if (process.platform === 'win32' && win) win.setOverlayIcon(n ? icon('badge.png') : null, n ? `${n} para revisar` : '');
}

function buildMenu() {
  const items = [{ label: 'Abrir o DevFlow', click: () => show() }, { type: 'separator' }];
  const list = box && box.toReview ? box.toReview : [];
  items.push({ label: list.length ? `Para revisar (${list.length})` : 'Nenhum PR esperando você', enabled: false });
  for (const p of list.slice(0, 12)) {
    const t = p.title.length > 55 ? `${p.title.slice(0, 52)}...` : p.title;
    items.push({ label: `${p.repoName}#${p.number}  ${t}`, click: () => openExternal(p.url) });
  }
  items.push({ type: 'separator' }, { label: 'Verificar agora', click: () => check() });
  if (upd && upd.available) items.push({ label: `Atualizar para a ${upd.latest}`, click: () => show('settings') });
  if (process.platform !== 'linux') {
    items.push({ label: 'Abrir ao ligar o computador', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin,
      click: (mi) => app.setLoginItemSettings({ openAtLogin: mi.checked, openAsHidden: true, args: ['--hidden'] }) });
  }
  items.push({ type: 'separator' }, { label: 'Sair', click: () => { quitting = true; app.quit(); } });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

// Opens a terminal with "gh auth login", so the dev logs in with the GitHub CLI of the machine.
function openLoginTerminal() {
  try {
    if (process.platform === 'win32') {
      spawn('cmd.exe', ['/c', 'start', '"GitHub login"', 'cmd', '/k', 'gh auth login'], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    } else if (process.platform === 'darwin') {
      spawn('osascript', ['-e', 'tell application "Terminal" to do script "gh auth login"', '-e', 'tell application "Terminal" to activate'], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('x-terminal-emulator', ['-e', 'gh auth login'], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    }
    return true;
  } catch { return false; }
}

// Opens a terminal or VS Code in the repository folder.
function detached(cmd, args, opts) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', ...opts });
    child.on('error', () => resolve(false));
    child.on('spawn', () => { child.unref(); resolve(true); });
  });
}
async function openTerminal(dir) {
  if (process.platform === 'win32') return detached('cmd.exe', ['/c', 'start', '""', 'cmd', '/k'], { cwd: dir, windowsHide: false });
  if (process.platform === 'darwin') return detached('open', ['-a', 'Terminal', dir]);
  return (await detached('x-terminal-emulator', [], { cwd: dir })) || detached('gnome-terminal', [`--working-directory=${dir}`]);
}
async function openEditor(dir) {
  const ok = await detached(process.platform === 'win32' ? 'code.cmd' : 'code', [dir], { shell: process.platform === 'win32', windowsHide: true });
  if (!ok) throw new Error('VS Code não encontrado. Instale e marque "Add to PATH".');
  return true;
}

// ---------- calls from the window ----------

const handlers = {
  'app:info': () => ({ version: app.getVersion(), platform: process.platform, org: ORG }),
  'github:check': () => github.check(ORG),
  'github:login': () => openLoginTerminal(),
  'config:get': () => cfg(),
  'config:set': (patch) => { const c = config.write(cfgDir(), patch || {}); schedule(); return { ...c, org: ORG }; },
  'sync:can': async () => (await syncRepos()).length > 0,
  'sync:repos': async () => (await syncRepos()).map((r) => r.full),
  'sync:watch': async ({ repo, number, branch, on }) => {
    if (!(await syncRepos()).some((r) => r.full === repo)) throw new Error('Só o devops (admin ou maintain no repositório) pode marcar isso.');
    const rest = cfg().syncWatch.filter((x) => !(x.repo === repo && x.number === number));
    return config.write(cfgDir(), { syncWatch: on ? [...rest, { repo, number, branch }] : rest }).syncWatch;
  },
  'sync:list': async () => Promise.all((await syncRepos()).map(async (r) => {
    try { return { dir: r.dir, name: r.name, ...(await sync.pending(r.dir, cfg())) }; } catch (e) { return { dir: r.dir, name: r.name, error: e.message }; }
  })),
  'sync:run': async ({ dir, sha, branch }) => {
    if (!(await syncRepos()).some((r) => r.dir === dir)) throw new Error('Só o devops (admin ou maintain no repositório) pode levar a main para a develop.');
    if (!cfg().syncConfirmed) {
      const c = cfg();
      const a = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['Fazer o merge', 'Cancelar'], defaultId: 1, cancelId: 1,
        message: `Fazer o merge da ${c.main} direto na ${c.develop}, sem PR?`,
        detail: `O DevFlow faz o merge numa cópia temporária e envia para a ${c.develop}. A sua branch atual e as suas alterações não mudam. Se houver conflito, nada é enviado. Esta pergunta aparece só na primeira vez.`,
      });
      if (a.response !== 0) return { canceled: true };
      config.write(cfgDir(), { syncConfirmed: true });
    }
    return syncOne(dir, { sha, branch });
  },
  'folder:pick': async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'Pasta com os seus repositórios' });
    return r.canceled ? null : r.filePaths[0];
  },
  'repos:list': () => repos.scan(cfg().folders, cfg()),
  'repo:status': (dir) => flow.status(dir),
  'repo:open': (dir) => shell.openPath(dir),
  'repo:terminal': (dir) => openTerminal(dir),
  'repo:code': (dir) => openEditor(dir),
  'repo:fetch': (dir) => flow.fetch(dir, cfg()),
  'repo:branches': async (dir) => {
    const names = (await flow.localBranches(dir)).filter((b) => flow.parseBranch(b));
    return Promise.all(names.map(async (b) => ({ branch: b, ...flow.parseBranch(b), prs: await flow.prsFor(dir, b, cfg()) })));
  },
  'flow:start': async ({ dirs, kind, input, description, publish }) => {
    const out = [];
    for (const dir of dirs) {
      try { out.push({ dir, ...(await flow.start(dir, kind, input, description, cfg(), { publish })) }); }
      catch (e) { out.push({ dir, error: e.message }); }
    }
    return out;
  },
  'flow:commit': ({ dir, fields, files }) => flow.commit(dir, fields, files),
  'dash:work': () => dash.work(cfg()),
  'ai:suggest': async ({ dir, files, branch }) => ai.suggest(dir, { command: cfg().aiCommand, files, branch, id: dir }),
  'ai:cancel': (dir) => ai.cancel(dir),
  'flow:push': (arg) => (typeof arg === 'string' ? flow.push(arg, cfg()) : flow.push(arg.dir, cfg(), arg.branch)),
  'flow:update': (dir) => flow.updateFromBase(dir, cfg()),
  'flow:finish': ({ dir, branch, title, draft }) => flow.finish(dir, cfg(), { branch, title, draft }),
  'flow:close': ({ dir, branch }) => flow.close(dir, branch, cfg()),
  'flow:switch': ({ dir, branch }) => flow.switchTo(dir, branch),
  'flow:pull': (dir) => flow.pull(dir, cfg()),
  'flow:discard': async ({ dir, files }) => {
    const r = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Descartar', 'Cancelar'], defaultId: 1, cancelId: 1,
      message: `Descartar as alterações de ${files.length} arquivo(s)?`, detail: 'Isso não tem volta.',
    });
    if (r.response !== 0) return { canceled: true };
    await flow.discard(dir, files);
    return { canceled: false };
  },
  'inbox:get': () => box,
  'jira:auth': () => jiraAuth.info(),
  'jira:setAuth': (a) => jiraAuth.write(a || {}),
  'jira:test': async () => jira.me(cfg(), await jiraAuth.read()),
  'jira:search': async (q) => {
    const list = await jira.search(cfg(), await jiraAuth.read(), q);
    return list.map((x) => { const p = x.branch ? flow.parseBranch(x.branch) : null; return { ...x, branchKind: p ? p.kind : '' }; });
  },
  // Every flow branch in the repositories (here and on GitHub, as of the last fetch), for the autocomplete.
  'branch:list': async () => {
    const list = await repos.scan(cfg().folders, cfg());
    const map = new Map();
    await Promise.all(list.filter((x) => !x.error).map(async (r) => {
      for (const b of await flow.flowBranches(r.dir, cfg())) {
        if (!map.has(b)) map.set(b, { branch: b, ...flow.parseBranch(b), repos: [] });
        map.get(b).repos.push(r.name);
      }
    }));
    return [...map.values()].sort((a, b) => b.key.localeCompare(a.key, undefined, { numeric: true }));
  },
  'jira:issue': async (key) => {
    const r = await jira.issue(cfg(), await jiraAuth.read(), key);
    const p = r.branch ? flow.parseBranch(r.branch) : null;
    return { ...r, branchKind: p ? p.kind : '' };
  },
  'update:get': () => upd || { current: app.getVersion(), packaged: app.isPackaged, source: FROM_SOURCE },
  'update:check': () => checkUpdate(),
  'update:install': () => installUpdate(),
  'inbox:check': () => check(),
  'open:url': (url) => openExternal(url),
  // Every flow branch of this computer, with the repositories that have it.
  'branches:all': async () => {
    const list = await repos.scan(cfg().folders, cfg());
    const map = new Map();
    await Promise.all(list.filter((r) => !r.error).map(async (r) => {
      for (const b of await flow.localBranches(r.dir)) {
        const info = flow.parseBranch(b);
        if (!info) continue;
        if (!map.has(b)) map.set(b, { branch: b, ...info, repos: [] });
        map.get(b).repos.push({ dir: r.dir, name: r.name, current: r.branch === b });
      }
    }));
    const out = [...map.values()];
    out.forEach((x) => x.repos.sort((a, b) => a.name.localeCompare(b.name)));
    return out.sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }) || a.branch.localeCompare(b.branch));
  },
  'branch:state': async ({ dir, branch }) => ({ ...(await flow.branchState(dir, branch, cfg())), prs: await flow.prsFor(dir, branch, cfg()) }),
  // The branches of a Jira id already in the repositories (here or on GitHub, as of the last fetch).
  'branch:find': async (key) => {
    const list = await repos.scan(cfg().folders, cfg());
    const map = new Map();
    for (const r of list.filter((x) => !x.error)) {
      for (const b of await flow.findByKey(r.dir, key, cfg())) {
        if (!map.has(b)) map.set(b, { branch: b, ...flow.parseBranch(b), repos: [] });
        map.get(b).repos.push(r.name);
      }
    }
    return [...map.values()];
  },
};

for (const [name, fn] of Object.entries(handlers)) {
  ipcMain.handle(name, async (_ev, arg) => {
    try { return { ok: true, data: await fn(arg) }; } catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  });
}

app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => {});
app.on('activate', () => show());
