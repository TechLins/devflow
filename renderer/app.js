'use strict';
/* global devflow */
// The DevFlow window: repositories on the left, the selected repository (or Revisar PRs / Configurações) on the right.

const state = { view: 'review', repos: [], dir: null, cfg: null, inbox: null, gh: null };
const $ = (id) => document.getElementById(id);
const main = $('main');

// ---------- small helpers ----------

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'disabled' || k === 'value' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}

// Reads that many cards may ask at the same time share one request (no duplicate git/gh calls in parallel).
const inflight = new Map();
const SHARED = new Set(['repo:status', 'repo:branches', 'branch:state', 'branches:all', 'repos:list', 'branch:list']);
function call(name, arg) {
  const key = SHARED.has(name) ? `${name} ${JSON.stringify(arg === undefined ? null : arg)}` : null;
  if (key && inflight.has(key)) return inflight.get(key);
  const p = devflow.call(name, arg).then((r) => { if (!r.ok) throw new Error(r.error); return r.data; });
  if (key) { inflight.set(key, p); p.then(() => inflight.delete(key), () => inflight.delete(key)); }
  return p;
}

let toastTimer;
function toast(text, isError) {
  const t = $('toast');
  t.textContent = text;
  t.className = isError ? 'toast error' : 'toast';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, isError ? 9000 : 5000);
}

// Runs an action with the button disabled and a spinner; shows errors as a toast.
async function busy(btn, fn) {
  const label = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = ''; btn.append(h('span', { class: 'spin' }), ' ', btn.dataset.busy || 'Aguarde...'); }
  try { return await fn(); } catch (e) { toast(e.message, true); return undefined; } finally { if (btn) { btn.disabled = false; btn.innerHTML = label; } }
}

function age(iso) {
  const ms = Date.now() - Date.parse(iso);
  if (!isFinite(ms)) return '';
  const hrs = Math.floor(ms / 3600000);
  if (hrs < 1) return `${Math.max(1, Math.floor(ms / 60000))} min`;
  if (hrs < 48) return `${hrs} h`;
  return `${Math.floor(hrs / 24)} dias`;
}

function jiraLink(key) {
  const base = state.cfg && state.cfg.jiraUrl;
  return base ? h('a', { onclick: () => call('open:url', `${base.replace(/\/+$/, '')}/browse/${key}`) }, key) : h('span', { class: 'mono' }, key);
}

// Devops only: on a hotfix/ or release/ PR into main, a box to bring it to develop as soon as it is merged.
let syncReposP = null;
const syncRepos = () => (syncReposP = syncReposP || call('sync:repos').catch(() => []));
const isWatched = (repo, number) => ((state.cfg && state.cfg.syncWatch) || []).some((w) => w.repo === repo && w.number === number);
function watchCtl(p) {
  const box = h('span', { class: 'watch' });
  const main = (state.cfg && state.cfg.main) || 'main';
  if (p.base !== main || !/^(hotfix|release)\//.test(p.head || '')) return box;
  syncRepos().then((list) => {
    if (!list.includes(p.repo)) return;
    const draw = () => {
      const on = isWatched(p.repo, p.number);
      const cb = h('input', { type: 'checkbox', checked: on, onchange: async () => {
        cb.disabled = true;
        try { state.cfg.syncWatch = await call('sync:watch', { repo: p.repo, number: p.number, branch: p.head, on: cb.checked }); } catch (e) { toast(e.message); }
        draw();
        const hm = findTab('home'); if (hm && hm.drawSync) hm.drawSync();
      } });
      box.replaceChildren(h('label', { class: 'row watch-l', title: 'Quando este PR tiver merge na main, o DevFlow leva a branch para a develop em todos os repositórios com o mesmo nome e avisa.' }, cb, 'Levar para a develop quando tiver merge'),
        ...(on ? [h('span', { class: 'pill ok' }, 'vai para a develop após o merge')] : []));
    };
    draw();
  });
  return box;
}

function ext(url, text) { return h('a', { onclick: () => call('open:url', url) }, text); }

// A card that opens and closes (accordion). Remembers whether the dev left it open.
function section(id, title, opts, ...body) {
  const key = `acc:${id}`;
  const saved = localStorage.getItem(key);
  const open = saved == null ? Boolean(opts && opts.open) : saved === '1';
  const el = h('details', { class: 'card acc', open }, h('summary', null, h('span', { class: 'chev' }), ...[].concat(title)), h('div', { class: 'acc-body' }, ...body));
  el.addEventListener('toggle', () => { localStorage.setItem(key, el.open ? '1' : '0'); if (el.open && opts && opts.onOpen) opts.onOpen(); });
  if (open && opts && opts.onOpen) setTimeout(opts.onOpen);
  return el;
}

const prPill = (p) => h('span', null, ext(p.url, `#${p.number} → ${p.baseRefName}`), ' ', h('span', { class: `pill ${p.state}` }, p.state === 'OPEN' ? (p.isDraft ? 'rascunho' : 'aberto') : p.state === 'MERGED' ? 'merge feito' : 'fechado'));

function closeModal() { $('modal').hidden = true; $('dialog').textContent = ''; }
function openModal(...kids) { const d = $('dialog'); d.textContent = ''; d.append(...kids); $('modal').hidden = false; }
$('modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

// ---------- tabs ----------
// Every page is a tab with its own DOM and data: switching tabs never asks git or GitHub again.
// Data is read when a tab opens for the first time, on "Atualizar", after an action in it, or when the
// window comes back to the front (only the visible repository, at most every 20 s).

const TAB_TITLE = { home: 'Início', review: 'Revisar PRs', branches: 'Branches', settings: 'Configurações' };
const tabs = [];
const tabId = (kind, dir) => (kind === 'repo' ? `repo:${dir}` : kind);
function findTab(kind, dir) { return tabs.find((t) => t.id === tabId(kind, dir)); }
function saveTabs() { localStorage.setItem('tabs', JSON.stringify({ list: tabs.map((t) => ({ kind: t.kind, dir: t.dir })), active: state.tab })); }

function openTab(kind, dir, opts = {}) {
  let t = findTab(kind, dir);
  if (!t) {
    t = { id: tabId(kind, dir), kind, dir: dir || null, pane: h('div', { class: 'pane', hidden: true }), loaded: false };
    tabs.push(t);
    main.append(t.pane);
  }
  if (opts.focus === false) { drawTabs(); saveTabs(); } else activate(t);
  return t;
}

function activate(t) {
  state.tab = t.id; state.view = t.kind; state.dir = t.dir;
  for (const x of tabs) x.pane.hidden = x !== t;
  document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('on', b.dataset.view === t.kind));
  requestAnimationFrame(() => { const on = $('tabbar').querySelector('.tab.on'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' }); });
  if (!t.loaded) loadTab(t);
  else if (t.stale) { t.stale = false; if (t.reload) t.reload(); else loadTab(t); }
  drawTabs(); renderRepoList(); saveTabs();
}

function closeTab(t) {
  if (t.kind === 'home') return;
  const i = tabs.indexOf(t);
  tabs.splice(i, 1);
  t.pane.remove();
  if (state.tab === t.id) activate(tabs[Math.max(0, i - 1)]); else { drawTabs(); saveTabs(); }
}

// Draws the whole page of a tab (first open, or the page's own "Atualizar").
function loadTab(t) {
  t.loaded = true; t.stale = false; t.at = Date.now();
  t.pane.textContent = '';
  const fn = { home: renderHome, review: renderReview, branches: renderBranches, settings: renderSettings, repo: renderRepo }[t.kind];
  return Promise.resolve().then(() => fn(t.pane, t)).catch((e) => { t.pane.append(h('div', { class: 'err' }, e.message)); });
}

let dragging = null;
// The mouse wheel over the tab bar scrolls it sideways (only when the tabs do not fit).
$('tabbar').addEventListener('wheel', (e) => {
  const bar = e.currentTarget;
  if (bar.scrollWidth <= bar.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  bar.scrollLeft += e.deltaY;
  e.preventDefault();
}, { passive: false });
function drawTabs() {
  const bar = $('tabbar');
  bar.textContent = '';
  for (const t of tabs) {
    const repo = t.kind === 'repo' ? state.repos.find((r) => r.dir === t.dir) : null;
    const label = repo ? repo.name : t.dir ? t.dir.split(/[\\/]/).pop() : TAB_TITLE[t.kind];
    const n = t.kind === 'review' && state.inbox && state.inbox.count;
    bar.append(h('div', { class: `tab${state.tab === t.id ? ' on' : ''}`, title: t.dir || label, draggable: 'true', onclick: () => activate(t), onauxclick: (e) => { if (e.button === 1) closeTab(t); },
      ondragstart: (e) => { dragging = t; e.dataTransfer.effectAllowed = 'move'; e.currentTarget.classList.add('dragging'); },
      ondragend: (e) => { dragging = null; e.currentTarget.classList.remove('dragging'); },
      ondragover: (e) => {
        if (!dragging || dragging === t) return;
        e.preventDefault(); e.dataTransfer.dropEffect = 'move';
        const r = e.currentTarget.getBoundingClientRect();
        const after = e.clientX > r.left + r.width / 2;
        e.currentTarget.classList.toggle('drop-after', after); e.currentTarget.classList.toggle('drop-before', !after);
      },
      ondragleave: (e) => e.currentTarget.classList.remove('drop-after', 'drop-before'),
      ondrop: (e) => {
        e.preventDefault();
        if (!dragging || dragging === t) return;
        const r = e.currentTarget.getBoundingClientRect();
        tabs.splice(tabs.indexOf(dragging), 1);
        tabs.splice(tabs.indexOf(t) + (e.clientX > r.left + r.width / 2 ? 1 : 0), 0, dragging);
        dragging = null;
        drawTabs(); saveTabs();
      } },
      h('span', { class: 'tname' }, label), n ? h('span', { class: 'badge' }, n) : null,
      repo && repo.files && repo.files.length ? h('span', { class: 'dot', title: `${repo.files.length} alteração(ões)` }) : null,
      t.kind === 'home' ? null : h('button', { type: 'button', class: 'x', title: 'Fechar aba', onclick: (e) => { e.stopPropagation(); closeTab(t); } }, '×')));
  }
}

// Opens (or focuses) the tab of a page.
function go(view, dir) { openTab(view, dir); }
// Draws the active page again (its "Atualizar" button).
function render() { const t = tabs.find((x) => x.id === state.tab); if (t) loadTab(t); }
// A page whose data changed elsewhere updates its cards now if visible, or when it is shown again.
function touch(t) {
  if (!t || !t.loaded) return;
  if (state.tab !== t.id) { t.stale = true; return; }
  if (t.reload) t.reload(); else loadTab(t);
}
function markStale(kind) { tabs.filter((x) => x.kind === kind).forEach(touch); }
function refreshRepoTab(dir) { touch(findTab('repo', dir)); }

document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));
$('reload').addEventListener('click', () => loadRepos());
devflow.on('nav', (v) => go(v));
devflow.on('update', (u) => { state.upd = u; drawUpdate(); });
devflow.on('sync', async () => {
  try { state.cfg = await call('config:get'); } catch { /* keep */ }
  const hm = findTab('home'); if (hm && hm.drawSync) hm.drawSync();
});
devflow.on('inbox', (b) => {
  state.inbox = b; updateBadge();
  const t = findTab('review'); if (t && t.loaded) loadTab(t);
  const hm = findTab('home'); if (hm && hm.drawInbox) hm.drawInbox();
});
window.addEventListener('focus', () => {
  const t = tabs.find((x) => x.id === state.tab);
  if (t && t.refresh && Date.now() - (t.at || 0) > 20000) t.refresh(['head', 'current', 'changes'], { prs: false });
});

function updateBadge() {
  const n = state.inbox && state.inbox.count ? state.inbox.count : 0;
  $('nbadge').hidden = !n;
  $('nbadge').textContent = n;
  document.title = n ? `(${n}) DevFlow` : 'DevFlow';
  drawTabs();
}

// ---------- repositories list ----------

async function loadRepos() {
  try { state.repos = await call('repos:list'); } catch (e) { toast(e.message, true); state.repos = []; }
  renderRepoList();
  drawTabs();
}

function renderRepoList() {
  const ul = $('repolist');
  ul.textContent = '';
  if (!state.repos.length) {
    ul.append(h('li', { class: 'muted', onclick: () => go('settings') }, 'Nenhum repositório. Escolha a pasta em Configurações.'));
    return;
  }
  for (const r of state.repos) {
    ul.append(h('li', { class: state.view === 'repo' && state.dir === r.dir ? 'on' : '', title: r.dir, onclick: () => go('repo', r.dir) },
      h('div', { class: 'rname' }, h('span', null, r.name), r.files && r.files.length ? h('span', { class: 'dot', title: `${r.files.length} alteração(ões)` }) : null),
      h('div', { class: 'rbranch mono' }, r.error ? 'erro ao ler' : (r.branch || '(sem branch)'))));
  }
}

// ---------- Início (dashboard) ----------
// What to do now and how the work is going. The PR cards use the inbox the app already checks in the
// background; the branch cards read the repositories once (one gh call per repository).

const PR_STATE = (p) => {
  if (p.draft) return h('span', { class: 'muted' }, 'rascunho');
  if (p.conflict) return h('span', { class: 'bad' }, 'com conflito');
  if (p.checks === 'fail') return h('span', { class: 'bad' }, 'checks falhando');
  if (p.decision === 'CHANGES_REQUESTED') return h('span', { class: 'bad' }, 'mudanças pedidas');
  if (p.decision === 'APPROVED') return h('span', { class: 'ok' }, 'aprovado');
  return h('span', { class: 'warn' }, 'faltam aprovações');
};
const stageOf = (b) => (b.prs.some((p) => p.state === 'OPEN') ? 'open' : b.prs.some((p) => p.state === 'MERGED') ? 'merged' : 'nopr');

async function renderHome(main, t) {
  const kpis = h('div', { class: 'kpis' });
  const when = h('span', { class: 'muted' });
  const card = (title, hint) => {
    const body = h('div');
    const count = h('span', { class: 'pill' });
    const more = h('span');
    const el = h('div', { class: 'card dcard' }, h('div', { class: 'row' }, h('strong', null, title), count, h('span', { class: 'spacer' }), more), hint ? h('div', { class: 'hint' }, hint) : null, body);
    return { el, body, count, more };
  };
  const C = {
    review: card('Para eu revisar', 'PRs da TechLins com revisão pedida a você, os mais antigos primeiro.'),
    mine: card('Meus PRs abertos'),
    work: card('Em andamento', 'Suas branches feature/fix/hotfix neste computador, por issue.'),
    close: card('Prontas para fechar', 'Os PRs já tiveram merge: apague a branch deste computador.'),
    attn: card('Atenção'),
    jira: card('Minhas issues no Jira', 'Abertas e atribuídas a você.'),
    sync: card('Levar a main para a develop', 'Só para o devops. Hotfix e release que já entraram na main e ainda não estão na develop: merge direto, sem PR. A sua branch e as suas alterações não mudam.'),
  };
  C.jira.el.hidden = true;
  C.sync.el.hidden = true;
  C.sync.el.classList.add('wide'); // full width: hotfix/release names are long
  let work = null;
  const spin = (c, text) => c.body.replaceChildren(h('div', { class: 'hint' }, h('span', { class: 'spin' }), ` ${text}`));
  const empty = (c, text) => c.body.replaceChildren(h('div', { class: 'empty small' }, text));
  const seeAll = (c, n, shown, fn) => { c.more.replaceChildren(n > shown ? h('a', { onclick: fn }, `ver todos (${n})`) : n ? h('a', { onclick: fn }, 'abrir') : ''); };
  const tile = (n, label, el, tone) => h('div', { class: `kpi ${n ? tone : ''}`, onclick: () => el.scrollIntoView({ behavior: 'smooth', block: 'start' }) }, h('b', null, n), h('span', null, label));

  function drawKpis() {
    const b = state.inbox;
    const issues = work ? new Set(work.branches.filter((x) => stageOf(x) !== 'merged').map((x) => x.key)).size : 0;
    const ready = work ? work.branches.filter((x) => stageOf(x) === 'merged').length : 0;
    kpis.replaceChildren(
      tile(b ? b.toReview.length : '…', 'para revisar', C.review.el, 'warn'),
      tile(b ? b.mine.length : '…', 'PRs meus abertos', C.mine.el, ''),
      tile(work ? issues : '…', 'issues em andamento', C.work.el, ''),
      tile(work ? ready : '…', 'prontas para fechar', C.close.el, 'ok'),
      tile(work ? attnItems().length : '…', 'pedem atenção', C.attn.el, 'bad'));
    when.textContent = work && work.at ? `atualizado ${age(work.at) === '1 min' ? 'agora' : `há ${age(work.at)}`}` : '';
  }

  function drawReview() {
    const b = state.inbox;
    if (!b) { spin(C.review, 'Procurando PRs...'); return; }
    const list = [...b.toReview].sort((x, y) => Date.parse(x.createdAt) - Date.parse(y.createdAt));
    C.review.count.textContent = list.length;
    seeAll(C.review, list.length, 5, () => go('review'));
    if (b.error) { C.review.body.replaceChildren(h('div', { class: 'err' }, b.error)); return; }
    if (!list.length) { empty(C.review, 'Ninguém está esperando a sua revisão.'); return; }
    C.review.body.replaceChildren(...list.slice(0, 5).map((p) => h('div', { class: 'ditem' },
      h('span', { class: 'mono muted' }, p.repoName), h('span', { class: 'grow' }, ext(p.url, `#${p.number} ${p.title}`), watchCtl(p)),
      h('span', { class: 'muted' }, p.author ? `@${p.author}` : ''), h('span', { class: 'warn', title: 'esperando há' }, age(p.createdAt)))));
  }

  function drawMine() {
    const b = state.inbox;
    if (!b) { spin(C.mine, 'Procurando PRs...'); return; }
    C.mine.count.textContent = b.mine.length;
    seeAll(C.mine, b.mine.length, 5, () => go('review'));
    if (!b.mine.length) { empty(C.mine, 'Você não tem PRs abertos.'); return; }
    // Problems first: conflict, failing checks, changes requested.
    const rank = (p) => (p.conflict ? 0 : p.checks === 'fail' ? 1 : p.decision === 'CHANGES_REQUESTED' ? 2 : p.decision === 'APPROVED' ? 4 : 3);
    const list = [...b.mine].sort((x, y) => rank(x) - rank(y));
    C.mine.body.replaceChildren(...list.slice(0, 5).map((p) => h('div', { class: 'ditem' },
      h('span', { class: 'mono muted' }, p.repoName), h('span', { class: 'grow' }, ext(p.url, `#${p.number} ${p.title}`)),
      h('span', { class: 'muted' }, `→ ${p.base}`), PR_STATE(p))));
  }

  function drawWork() {
    if (!work) { spin(C.work, 'Lendo as branches...'); return; }
    if (work.error) { C.work.body.replaceChildren(h('div', { class: 'err' }, work.error)); return; }
    const active = work.branches.filter((x) => stageOf(x) !== 'merged');
    const byKey = new Map();
    for (const x of active) { if (!byKey.has(x.key)) byKey.set(x.key, []); byKey.get(x.key).push(x); }
    C.work.count.textContent = byKey.size;
    seeAll(C.work, byKey.size, 5, () => go('branches'));
    if (!byKey.size) { empty(C.work, 'Nenhuma branch em andamento. Comece uma pelo Jira ou pela tela do repositório.'); return; }
    C.work.body.replaceChildren(...[...byKey.entries()].slice(0, 5).map(([key, rows]) => h('div', { class: 'ditem col' },
      h('div', { class: 'row' }, h('span', { class: `pill ${rows[0].kind}` }, KIND_LABEL[rows[0].kind]), jiraLink(key), h('span', { class: 'mono muted grow' }, rows[0].slug.replace(/-/g, ' '))),
      ...rows.map((x) => {
        const bits = [];
        if (x.current) bits.push(h('span', { class: 'ok' }, 'atual'));
        if (x.dirty && x.current) bits.push(h('span', { class: 'bad' }, `${x.dirty} sem commit`));
        if (x.ahead) bits.push(h('span', { class: 'warn' }, `${x.ahead} para enviar`));
        if (!x.remote) bits.push(h('span', { class: 'warn' }, 'não publicada'));
        if (stageOf(x) === 'nopr') bits.push(h('span', { class: 'muted' }, 'sem PR ainda'));
        x.prs.filter((p) => p.state === 'OPEN').forEach((p) => bits.push(prPill({ ...p, baseRefName: p.baseRefName })));
        return h('div', { class: 'row sub-row' }, h('a', { onclick: () => go('repo', x.dir) }, x.repo), bits.map((y, j) => [j ? ' · ' : ' ', y]));
      }))));
  }

  function drawClose() {
    if (!work) { spin(C.close, 'Lendo as branches...'); return; }
    const ready = work.branches.filter((x) => stageOf(x) === 'merged');
    C.close.count.textContent = ready.length;
    seeAll(C.close, 0, 0, null);
    if (!ready.length) { empty(C.close, 'Nada para fechar.'); return; }
    C.close.body.replaceChildren(...ready.map((x) => {
      const row = h('div', { class: 'ditem' }, h('span', { class: 'mono grow' }, x.branch), h('a', { onclick: () => go('repo', x.dir) }, x.repo),
        h('button', { class: 'btn', 'data-busy': 'Fechando...', title: x.current ? 'É a branch atual: o DevFlow volta para a main e apaga a branch' : 'Apaga a branch deste computador', onclick: (e) => busy(e.currentTarget, async () => {
          const r = await call('flow:close', { dir: x.dir, branch: x.branch });
          toast(r.note);
          work.branches = work.branches.filter((y) => y !== x);
          row.classList.add('gone');
          setTimeout(() => { row.remove(); C.close.count.textContent = work.branches.filter((y) => stageOf(y) === 'merged').length; if (!C.close.body.children.length) empty(C.close, 'Nada para fechar.'); }, 250);
          drawKpis();
          refreshRepoTab(x.dir); markStale('branches');
          if (x.current) loadRepos();
        }) }, 'Fechar'));
      return row;
    }));
  }

  function attnItems() {
    const out = [];
    if (state.gh && !state.gh.loggedIn) out.push({ text: 'GitHub sem login: rode gh auth login no terminal.', go: () => go('settings') });
    if (state.upd && state.upd.available) out.push({ text: `DevFlow ${state.upd.latest} disponível.`, go: () => go('settings') });
    for (const a of (work && work.attention) || []) out.push({ text: `${a.repo}: ${a.text}`, go: () => go('repo', a.dir), kind: a.kind });
    for (const r of state.repos.filter((x) => x.error)) out.push({ text: `${r.name}: ${r.error}`, go: () => go('repo', r.dir) });
    return out;
  }
  function drawAttn() {
    if (!work) { spin(C.attn, 'Conferindo os repositórios...'); return; }
    const items = attnItems();
    C.attn.count.textContent = items.length;
    if (!items.length) { empty(C.attn, 'Tudo em dia.'); return; }
    C.attn.body.replaceChildren(...items.map((x) => h('div', { class: 'ditem' }, h('span', { class: x.kind === 'conflict' ? 'bad' : 'warn' }, '●'), h('a', { class: 'grow', onclick: x.go }, x.text))));
  }

  // Jira (only with the token): the project comes from the dev's branches.
  async function drawJira() {
    let auth;
    try { auth = await call('jira:auth'); } catch { auth = null; }
    if (!auth || !auth.hasToken) { C.jira.el.hidden = true; return; }
    const keys = (work ? work.branches.map((x) => x.key) : []).concat(state.repos.map((r) => r.flow && r.flow.key).filter(Boolean));
    const count = {};
    keys.forEach((k) => { const p = k.split('-')[0]; count[p] = (count[p] || 0) + 1; });
    const project = Object.keys(count).sort((a, b) => count[b] - count[a])[0];
    if (!project) { C.jira.el.hidden = true; return; }
    C.jira.el.hidden = false;
    C.jira.el.classList.add('loading');
    let list;
    try { list = await call('jira:search', project); } catch (e) { C.jira.body.replaceChildren(h('div', { class: 'err' }, e.message)); return; } finally { C.jira.el.classList.remove('loading'); }
    C.jira.count.textContent = list.length;
    if (!list.length) { empty(C.jira, `Nenhuma issue aberta sua em ${project}.`); return; }
    const byStatus = new Map();
    list.forEach((i) => { if (!byStatus.has(i.status)) byStatus.set(i.status, []); byStatus.get(i.status).push(i); });
    const started = new Set(work ? work.branches.map((x) => x.key) : []);
    const repoFor = () => state.repos.find((r) => r.dir === (tabs.find((x) => x.kind === 'repo') || {}).dir) || state.repos[0];
    C.jira.body.replaceChildren(...[...byStatus.entries()].map(([st, items]) => h('div', null, h('div', { class: 'hint', style: 'margin-top:8px' }, st),
      ...items.map((i) => h('div', { class: 'ditem' }, jiraLink(i.key), h('span', { class: 'grow' }, i.summary), h('span', { class: 'muted' }, i.type),
        started.has(i.key) ? h('span', { class: 'ok' }, 'em andamento')
          : repoFor() ? h('button', { class: 'btn', title: i.branch ? `Branch: ${i.branch}` : 'Sem campo Branch: o DevFlow monta pelo id e o título', onclick: () => startDialog(i.branchKind || (/bug/i.test(i.type) ? 'fix' : 'feature'), repoFor(), i.branch || i.key) }, 'Iniciar') : null)))));
  }

  // Devops only. Default view: one row per hotfix/release branch with the repositories where it entered main
  // (same name) and is not in develop yet; the other view is one row per repository.
  async function drawSync() {
    let list;
    try { list = await call('sync:list'); } catch { list = []; }
    C.sync.el.hidden = !list.length;
    if (!list.length) return;
    const msgs = new Map(); // `${dir}|${branch}` -> result shown in the row
    const kept = new Map(); // rows already merged: they stay in their branch line, with "feito", after the list reloads
    let view = localStorage.getItem('syncView') || 'branch';
    const reloadList = async () => { try { list = await call('sync:list'); } catch { /* keep the old one */ } };
    const result = (r, e) => (e ? h('span', { class: 'bad' }, e.message) : r.merged ? h('span', { class: 'ok' }, 'feito') : h('span', { class: 'muted' }, r.note));
    // Runs the merges one after the other; stops if the dev cancels the first confirmation.
    const run = async (jobs) => {
      const done = [];
      for (const j of jobs) {
        let r = null;
        let err = null;
        try { r = await call('sync:run', { dir: j.x.dir, sha: j.sha, branch: j.branch }); } catch (e) { err = e; }
        if (r && r.canceled) break;
        msgs.set(`${j.x.dir}|${j.branch || ''}`, result(r || {}, err));
        if (r && r.merged) {
          done.push(j.x.name);
          refreshRepoTab(j.x.dir);
          const it = j.branch && j.x.items.find((i) => i.branch === j.branch);
          if (it) kept.set(`${j.x.dir}|${j.branch}`, { x: j.x, it, before: [] });
        }
        draw();
      }
      await reloadList();
      draw();
      if (done.length) toast(`Merge na develop enviado em: ${done.join(', ')}.`);
    };
    const btn = (label, jobs) => h('button', { class: 'btn', 'data-busy': 'Fazendo merge...', onclick: (e) => busy(e.currentTarget, () => run(jobs)) }, label);

    function byBranch() {
      const groups = new Map();
      for (const x of list.filter((y) => y.ahead && !y.error)) {
        for (const it of x.items) {
          if (!groups.has(it.branch)) groups.set(it.branch, { branch: it.branch, at: it.at, repos: [] });
          const g = groups.get(it.branch);
          if (it.at < g.at) g.at = it.at;
          g.repos.push({ x, it, before: x.items.filter((o) => o.at < it.at).map((o) => o.branch) });
        }
      }
      for (const [key, k] of kept) {
        if (!groups.has(k.it.branch)) groups.set(k.it.branch, { branch: k.it.branch, at: k.it.at, repos: [] });
        const g = groups.get(k.it.branch);
        if (!g.repos.some((r) => `${r.x.dir}|${g.branch}` === key)) g.repos.push(k);
      }
      const rows = [...groups.values()].sort((a, b) => a.at.localeCompare(b.at)).map((g) => {
        const kind = /^hotfix\//.test(g.branch) ? 'hotfix' : 'release';
        return h('div', { class: 'ditem col' },
          h('div', { class: 'row' }, h('span', { class: `pill ${kind}` }, kind === 'hotfix' ? 'Hotfix' : 'Release'), h('span', { class: 'mono grow' }, g.branch),
            h('span', { class: 'muted' }, `merge na main há ${age(g.at)}`),
            (() => {
              const left = g.repos.filter((r) => !kept.has(`${r.x.dir}|${g.branch}`));
              if (!left.length) return h('span', { class: 'ok' }, 'na develop');
              return btn(left.length > 1 ? `Merge na develop (${left.length} repositórios)` : 'Merge na develop', left.map((r) => ({ x: r.x, sha: r.it.sha, branch: g.branch })));
            })()),
          ...g.repos.map((r) => h('div', { class: 'row sub-row' }, h('a', { onclick: () => go('repo', r.x.dir) }, r.x.name),
            msgs.get(`${r.x.dir}|${g.branch}`) || h('span', { class: 'warn' }, 'falta na develop'),
            r.before.length ? h('span', { class: 'muted' }, `· vem junto: ${r.before.join(', ')}`) : null)));
      });
      const other = list.filter((x) => x.ahead && !x.error && !x.items.length);
      if (other.length) {
        rows.push(h('div', { class: 'ditem col' }, h('div', { class: 'row' }, h('span', { class: 'grow muted' }, 'Commits na main sem hotfix/ ou release/'), btn('Merge na develop', other.map((x) => ({ x })))),
          ...other.map((x) => h('div', { class: 'row sub-row' }, h('a', { onclick: () => go('repo', x.dir) }, x.name), msgs.get(`${x.dir}|`) || h('span', { class: 'warn' }, `${x.ahead} commit(s)`)))));
      }
      return rows;
    }

    function byRepo() {
      return list.filter((x) => x.ahead || x.error).map((x) => h('div', { class: 'ditem' }, h('a', { onclick: () => go('repo', x.dir) }, x.name),
        h('span', { class: 'grow' }, x.error ? h('span', { class: 'bad' }, x.error)
          : msgs.get(`${x.dir}|`) || h('span', null, h('span', { class: 'warn' }, `${x.ahead} commit(s) da main fora da develop`), x.items.length ? h('span', { class: 'muted' }, ` · ${x.items.map((i) => i.branch).join(', ')}`) : null)),
        x.error ? null : btn('Merge na develop', [{ x }])));
    }

    function draw() {
      const late = list.filter((x) => x.ahead && !x.error);
      const branches = new Set(late.flatMap((x) => x.items.map((i) => i.branch)));
      C.sync.count.textContent = view === 'branch' ? branches.size + (late.some((x) => !x.items.length) ? 1 : 0) : late.length;
      const toggle = h('span', { class: 'seg' },
        h('button', { type: 'button', class: view === 'branch' ? 'on' : '', onclick: () => { view = 'branch'; localStorage.setItem('syncView', view); draw(); } }, 'por branch'),
        h('button', { type: 'button', class: view === 'repo' ? 'on' : '', onclick: () => { view = 'repo'; localStorage.setItem('syncView', view); draw(); } }, 'por repositório'));
      C.sync.more.replaceChildren(toggle, late.length > 1 ? btn('Fazer em todos', late.map((x) => ({ x }))) : '');
      const rows = view === 'branch' ? byBranch() : byRepo();
      const errors = view === 'branch' ? list.filter((x) => x.error).map((x) => h('div', { class: 'ditem' }, h('a', { onclick: () => go('repo', x.dir) }, x.name), h('span', { class: 'bad grow' }, x.error))) : [];
      const ok = list.filter((x) => !x.ahead && !x.error);
      const marks = (state.cfg && state.cfg.syncWatch) || [];
      const marked = marks.length ? h('div', { class: 'ditem col' },
        h('div', { class: 'row' }, h('strong', { class: 'grow' }, 'PRs marcados para ir à develop após o merge'), h('span', { class: 'muted' }, 'conferidos a cada verificação de PRs')),
        ...marks.map((w) => h('div', { class: 'row sub-row' }, h('span', { class: 'mono' }, w.branch), h('span', { class: 'muted grow' }, `${w.repo.split('/')[1]} #${w.number} · aguardando merge na main`),
          h('a', { onclick: async () => { try { state.cfg.syncWatch = await call('sync:watch', { ...w, on: false }); } catch (e) { toast(e.message); } draw(); } }, 'desmarcar')))) : null;
      C.sync.body.replaceChildren(...(marked ? [marked] : []),...(rows.length || errors.length ? [...rows, ...errors] : [h('div', { class: 'empty small' }, 'A develop já tem tudo da main em todos os repositórios.')]),
        ...(ok.length && (rows.length || errors.length) ? [h('div', { class: 'hint', style: 'margin-top:6px' }, `Em dia: ${ok.map((x) => x.name).join(', ')}.`)] : []));
    }
    draw();
  }
  t.drawSync = drawSync;

  const drawAll = () => { drawKpis(); drawReview(); drawMine(); drawWork(); drawClose(); drawAttn(); };
  const reload = async (withInbox) => {
    const cards = [C.work, C.close, C.attn].concat(withInbox ? [C.review, C.mine] : []);
    cards.forEach((c) => c.el.classList.add('loading'));
    const jobs = [call('dash:work').then((w) => { work = w; }, (e) => { work = { error: e.message, branches: [], attention: [] }; })];
    if (withInbox) jobs.push(call('inbox:check').then((b) => { state.inbox = b; updateBadge(); }, () => {}));
    await Promise.all(jobs);
    cards.forEach((c) => c.el.classList.remove('loading'));
    t.at = Date.now();
    drawAll();
    drawJira();
    drawSync();
  };
  t.reload = () => reload(false);
  t.drawInbox = () => { drawKpis(); drawReview(); drawMine(); };
  main.append(h('div', { class: 'row' }, h('h1', null, 'Início'), h('span', { class: 'spacer' }), when,
    h('button', { class: 'btn', title: 'Lê de novo os repositórios e os PRs', 'data-busy': 'Atualizando...', onclick: (e) => busy(e.currentTarget, () => reload(true)) }, '↻ Atualizar')),
  h('div', { class: 'sub' }, 'O que fazer agora e como está o seu trabalho na TechLins.'), kpis,
  h('div', { class: 'dgrid' }, C.sync.el, C.review.el, C.mine.el, C.work.el, C.close.el, C.attn.el, C.jira.el));
  drawAll();
  // Updates by itself on the interval of Configurações, only while this tab is on screen.
  clearInterval(t.timer);
  t.timer = setInterval(() => {
    if (state.tab === t.id && document.hasFocus() && Date.now() - (t.at || 0) > ((state.cfg && state.cfg.checkEveryMin) || 3) * 60000) reload(false);
    else drawKpis();
  }, 30000);
  await reload(false);
}

// ---------- Revisar PRs ----------

function renderReview(main) {
  const b = state.inbox;
  const refresh = h('button', { class: 'btn', 'data-busy': 'Verificando...', onclick: (e) => busy(e.currentTarget, async () => { state.inbox = await call('inbox:check'); updateBadge(); render(); }) }, 'Verificar agora');
  main.append(h('div', { class: 'row' }, h('h1', null, 'Revisar PRs'), h('span', { class: 'spacer' }), refresh));
  main.append(h('div', { class: 'sub' }, 'PRs abertos da TechLins com revisão pedida a você ou ao seu time, e os seus PRs. O DevFlow verifica sozinho e avisa quando chega um novo.'));
  if (!b) { main.append(h('div', { class: 'empty' }, h('span', { class: 'spin' }), ' Procurando PRs...')); return; }
  if (b.error) main.append(h('div', { class: 'err' }, b.error));
  const table = (list, mine) => {
    if (!list.length) return h('div', { class: 'empty' }, mine ? 'Você não tem PRs abertos.' : 'Ninguém está esperando a sua revisão.');
    return h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'Repositório'), h('th', null, 'Pull request'), h('th', null, mine ? 'Revisão' : 'Autor'), h('th', null, 'Branches'), h('th', null, 'Aberto há'))),
      h('tbody', null, list.map((p) => {
        const flowInfo = /^(feature|fix|hotfix)\/([A-Za-z][A-Za-z0-9]+-\d+)/.exec(p.head || '');
        const st = p.decision === 'APPROVED' ? h('span', { class: 'ok' }, 'aprovado') : p.decision === 'CHANGES_REQUESTED' ? h('span', { class: 'bad' }, 'alterações pedidas') : h('span', { class: 'warn' }, 'esperando revisão');
        return h('tr', null,
          h('td', { class: 'mono' }, p.repoName),
          h('td', null, ext(p.url, `#${p.number} ${p.title}`), flowInfo ? h('div', { class: 'hint' }, 'Jira: ', jiraLink(flowInfo[2].toUpperCase())) : null, watchCtl(p)),
          h('td', null, mine ? st : (p.author ? `@${p.author}` : '')),
          h('td', { class: 'mono muted' }, `${p.head} → ${p.base}`),
          h('td', { class: 'muted' }, age(p.createdAt)));
      })));
  };
  main.append(h('h2', null, `Esperando a sua revisão (${b.toReview.length})`), table(b.toReview, false));
  main.append(h('h2', null, `Seus PRs (${b.mine.length})`), table(b.mine, true));
  if (b.at) main.append(h('div', { class: 'hint', style: 'margin-top:14px' }, `Como @${b.me}, verificado às ${new Date(b.at).toLocaleTimeString()}.`));
}

// ---------- one repository ----------

const KIND_LABEL = { feature: 'Feature', fix: 'Fix', hotfix: 'Hotfix' };
const KIND_HELP = {
  feature: 'História ou Tarefa. Sai da main; ao finalizar, abre o PR para a develop.',
  fix: 'Bug. Sai da develop; ao finalizar, abre o PR para a develop.',
  hotfix: 'Bug crítico em produção, só por decisão do PO. Sai da main; ao finalizar, abre o PR para a main.',
};
const baseOf = (kind) => { const c = state.cfg || {}; return kind === 'fix' ? (c.develop || 'develop') : (c.main || 'main'); };
const targetsOf = (kind) => { const c = state.cfg || {}; return kind === 'hotfix' ? (c.main || 'main') : (c.develop || 'develop'); };

async function renderRepo(main, t) {
  const repo = state.repos.find((r) => r.dir === t.dir);
  if (!repo) { main.append(h('div', { class: 'err' }, `Repositório não encontrado: ${t.dir}. Confira as pastas em Configurações.`)); return; }
  const c = state.cfg || {};
  const mainName = c.main || 'main';
  // Each card has its own slot: an action redraws only the cards it changes.
  const slots = { head: h('div', { class: 'slot' }, h('div', { class: 'empty' }, h('span', { class: 'spin' }), ' Lendo o repositório...')), current: h('div', { class: 'slot' }), changes: h('div', { class: 'slot' }), mine: h('div', { class: 'slot' }) };
  let s = null;
  let prs = null;
  let prsOf = '';

  const refresh = async (parts = ['head', 'current', 'changes'], opts = {}) => {
    parts.forEach((p) => slots[p].classList.add('loading'));
    try {
      s = await call('repo:status', repo.dir);
      Object.assign(repo, s);
      t.at = Date.now();
      renderRepoList(); drawTabs();
      if (parts.includes('head')) drawHead();
      if (parts.includes('current')) drawCurrent(opts.prs !== false || prsOf !== s.branch);
      if (parts.includes('changes')) drawChanges();
      if (parts.includes('mine')) drawMine();
    } catch (e) { toast(e.message, true); } finally { parts.forEach((p) => slots[p].classList.remove('loading')); }
  };
  t.refresh = refresh;
  const all = () => refresh(['head', 'current', 'changes', 'mine']);
  t.reload = all;

  function drawHead() {
    const fetchBtn = h('button', { class: 'btn', 'data-busy': 'Buscando...', onclick: (e) => busy(e.currentTarget, async () => { await call('repo:fetch', repo.dir); toast('Novidades do GitHub buscadas.'); await refresh(['head', 'current']); }) }, 'Buscar do GitHub');
    const sync = s.upstream ? `${s.ahead ? `${s.ahead} para enviar` : ''}${s.ahead && s.behind ? ' · ' : ''}${s.behind ? `${s.behind} para baixar` : ''}` || 'em dia com o GitHub' : 'não publicada';
    slots.head.replaceChildren(
      h('div', { class: 'row' }, h('h1', null, repo.name), h('span', { class: 'spacer' }), fetchBtn,
        h('button', { class: 'btn', title: 'Ler de novo o repositório', 'data-busy': 'Atualizando...', onclick: (e) => busy(e.currentTarget, all) }, '↻'),
        h('button', { class: 'btn', onclick: () => call('repo:open', repo.dir) }, 'Pasta'),
        h('button', { class: 'btn', onclick: () => call('repo:terminal', repo.dir).catch((e) => toast(e.message, true)) }, 'Terminal'),
        h('button', { class: 'btn', onclick: () => call('repo:code', repo.dir).catch((e) => toast(e.message, true)) }, 'VS Code'),
        repo.full ? h('button', { class: 'btn', onclick: () => call('open:url', `https://github.com/${repo.full}`) }, 'Ver no GitHub') : null),
      h('div', { class: 'sub row' }, 'Branch atual:', h('span', { class: 'mono' }, s.branch || '(nenhuma)'),
        s.flow ? h('span', { class: `pill ${s.flow.kind}` }, KIND_LABEL[s.flow.kind]) : null, h('span', { class: 'muted' }, `· ${sync}`),
        s.behind ? h('button', { class: 'btn', 'data-busy': 'Baixando...', onclick: (e) => busy(e.currentTarget, async () => { await call('flow:pull', repo.dir); toast('Commits baixados.'); await refresh(['head', 'current', 'changes']); }) }, `Baixar ${s.behind} commit(s)`) : null,
        s.branch !== mainName ? h('button', { class: 'btn', 'data-busy': 'Trocando...', onclick: (e) => busy(e.currentTarget, async () => { await call('flow:switch', { dir: repo.dir, branch: mainName }); await all(); }) }, `Ir para a ${mainName}`) : null));
  }

  function drawCurrent(fetchPrs) {
    if (!s.flow) { slots.current.replaceChildren(); return; }
    const targets = targetsOf(s.flow.kind);
    const prBox = h('div', { class: 'hint' });
    const drawPrs = () => { prBox.textContent = ''; prBox.append(prs && prs.length ? h('div', { class: 'row', style: 'margin-top:8px' }, prs.map(prPill)) : 'Ainda sem PR.'); };
    slots.current.replaceChildren(section('current', [h('strong', null, `${KIND_LABEL[s.flow.kind]} `), jiraLink(s.flow.key), h('span', { class: 'mono muted' }, s.branch)], { open: true },
      h('div', { class: 'row' },
        h('button', { class: 'btn', 'data-busy': 'Enviando...', disabled: Boolean(s.files.length), title: s.files.length ? 'Faça o commit antes' : '', onclick: (e) => busy(e.currentTarget, async () => { await call('flow:push', repo.dir); toast('Commits enviados ao GitHub.'); await refresh(['head', 'current'], { prs: false }); }) }, 'Enviar commits'),
        h('button', { class: 'btn', 'data-busy': 'Atualizando...', disabled: Boolean(s.files.length), onclick: (e) => busy(e.currentTarget, async () => { const r = await call('flow:update', repo.dir); toast(r.note); await refresh(['head', 'current'], { prs: false }); }) }, `Atualizar com a ${baseOf(s.flow.kind)}`),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn primary', disabled: Boolean(s.files.length), title: s.files.length ? 'Faça o commit antes' : '', onclick: () => finishDialog(repo, s, targets, () => refresh(['head', 'current'])) }, `Finalizar: abrir PR para ${targets}`)),
      h('div', { class: 'hint', style: 'margin-top:8px' }, 'Finalizar não faz merge: abre o PR, e o merge é do PO no corte. Ao mover o card para Pronto para Teste, comente na issue as Notas para o QA e de deploy.'),
      prBox));
    if (!fetchPrs && prsOf === s.branch) { drawPrs(); return; }
    prBox.append(h('span', { class: 'spin' }), ' Procurando PRs...');
    const branch = s.branch;
    call('repo:branches', repo.dir).then((list) => {
      const mineB = list.find((b) => b.branch === branch);
      prs = mineB ? mineB.prs : []; prsOf = branch;
      drawPrs();
    }).catch(() => { prBox.textContent = ''; });
  }

  function drawChanges() {
    const box = h('div');
    const keep = slots.changes.keep ? slots.changes.keep() : null;
    slots.changes.replaceChildren(section('changes', h('strong', null, `Alterações (${s.files.length})`), { open: true }, box));
    slots.changes.keep = renderChanges(box, repo, s, keep, (what) => {
      if (what === 'commit') slots.changes.keep = null;
      return refresh(['head', 'current', 'changes'], { prs: false });
    });
  }

  function drawMine() {
    const mineBox = h('div', null, h('div', { class: 'hint' }, h('span', { class: 'spin' }), ' Lendo...'));
    const loadMine = () => call('repo:branches', repo.dir).then((list) => {
      mineBox.textContent = '';
      if (!list.length) { mineBox.append(h('div', { class: 'empty' }, 'Nenhuma branch feature/, fix/ ou hotfix/ neste computador.')); return; }
      mineBox.append(h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Branch'), h('th', null, 'Jira'), h('th', null, 'PRs'), h('th', null, ''))),
        h('tbody', null, list.map((b) => {
          const merged = b.prs.length && b.prs.every((p) => p.state !== 'OPEN') && b.prs.some((p) => p.state === 'MERGED');
          // Closing a branch removes only its row (and redraws the top cards only if it was the current branch).
          const close = async () => {
            const r = await call('flow:close', { dir: repo.dir, branch: b.branch });
            toast(r.note);
            tr.classList.add('gone');
            setTimeout(() => tr.remove(), 250);
            if (b.branch === s.branch) await refresh(['head', 'current', 'changes'], { prs: false });
            else { repo.branch = s.branch; renderRepoList(); }
            markStale('branches');
          };
          const tr = h('tr', null,
            h('td', { class: 'mono' }, b.branch, b.branch === s.branch ? h('span', { class: 'muted' }, ' (atual)') : null),
            h('td', null, jiraLink(b.key)),
            h('td', null, b.prs.length ? b.prs.map((p) => h('div', null, prPill(p))) : h('span', { class: 'muted' }, 'sem PR')),
            h('td', null, h('div', { class: 'row' },
              b.branch !== s.branch ? h('button', { class: 'btn', 'data-busy': 'Trocando...', onclick: (e) => busy(e.currentTarget, async () => { await call('flow:switch', { dir: repo.dir, branch: b.branch }); await all(); }) }, 'Trocar') : null,
              merged ? h('button', { class: 'btn', title: 'Os PRs já têm merge: volta para a main e apaga a branch deste computador', 'data-busy': 'Fechando...', onclick: (e) => busy(e.currentTarget, close) }, 'Fechar') : null)));
          return tr;
        }))));
    }).catch((e) => { mineBox.textContent = e.message; });
    slots.mine.replaceChildren(section('mine', [h('strong', null, 'Minhas branches deste repositório'), h('span', { class: 'hint' }, 'Para ver uma branch em todos os repositórios, use Branches no menu.')], { open: false, onOpen: loadMine }, mineBox));
  }

  main.append(slots.head,
    section('start', [h('strong', null, 'Iniciar'), h('span', { class: 'hint' }, 'Feature e hotfix saem da main; fix sai da develop. A branch é publicada no GitHub.')], { open: true },
      h('div', { class: 'row' }, ['feature', 'fix', 'hotfix'].map((k) => h('button', { class: 'btn kind', onclick: () => startDialog(k, repo) }, `Iniciar ${KIND_LABEL[k]}`)))),
    slots.current, slots.changes, slots.mine);
  await all();
}

function renderChanges(box, repo, s, keep, done) {
  if (!s.files.length) { box.append(h('div', { class: 'empty' }, 'Nenhuma alteração. Edite no seu editor; o DevFlow mostra aqui para o commit.')); return; }
  const checks = s.files.map((f) => h('input', { type: 'checkbox', checked: !(keep && keep.off.includes(f.path)), value: f.path }));
  box.append(h('div', { class: 'files' }, s.files.map((f, i) =>
    h('label', null, checks[i], h('span', { class: `fstate ${f.state}` }, f.state === '?' ? '+' : f.state), h('span', { class: 'mono' }, f.path)))));
  const selected = () => checks.filter((x) => x.checked).map((x) => x.value);

  const type = h('select', null, [['feat', 'feat: funcionalidade'], ['fix', 'fix: correção'], ['refactor', 'refactor'], ['style', 'style'], ['test', 'test'], ['docs', 'docs'], ['chore', 'chore'], ['perf', 'perf'], ['build', 'build'], ['ci', 'ci']]
    .map(([v, t]) => h('option', { value: v, selected: v === (s.flow && s.flow.kind !== 'feature' ? 'fix' : 'feat') }, t)));
  const scope = h('input', { type: 'text', placeholder: 'ex.: bolao (opcional)' });
  const message = h('input', { type: 'text', placeholder: 'o que mudou, em português' });
  const body = h('textarea', { placeholder: 'Detalhes (opcional)' });
  // What the dev typed survives a refresh of the card.
  if (keep) { type.value = keep.type; scope.value = keep.scope; message.value = keep.message; body.value = keep.body; }
  const preview = h('div', { class: 'preview mono' });
  const key = s.flow ? s.flow.key : '';
  const upd = () => {
    const sc = scope.value.trim();
    preview.textContent = `${type.value}${sc ? `(${sc})` : ''}: ${message.value.trim() || '...'}${key ? `\n\nRefs: ${key}` : ''}`;
  };
  [type, scope, message, body].forEach((x) => x.addEventListener('input', upd));
  upd();
  const commitBtn = h('button', { class: 'btn primary', 'data-busy': 'Fazendo commit...', onclick: (e) => busy(e.currentTarget, async () => {
    const files = selected();
    if (!files.length) throw new Error('Escolha os arquivos.');
    await call('flow:commit', { dir: repo.dir, fields: { type: type.value, scope: scope.value, message: message.value, body: body.value }, files });
    toast('Commit feito. Use "Enviar commits" para mandar ao GitHub.');
    await done('commit');
  }) }, `Commit em ${s.branch || 'HEAD'}`);
  const discardBtn = h('button', { class: 'btn danger', onclick: (e) => busy(e.currentTarget, async () => {
    const r = await call('flow:discard', { dir: repo.dir, files: selected() });
    if (!r.canceled) { toast('Alterações descartadas.'); await done('discard'); }
  }) }, 'Descartar selecionados');
  const aiRow = h('div', { class: 'row', style: 'margin-top:12px' });
  box.append(aiRow, h('div', { class: 'form', style: 'margin-top:12px' },
    h('label', null, 'Tipo'), type, h('label', null, 'Escopo'), scope, h('label', null, 'Descrição'), message, h('label', null, 'Corpo'), body,
    h('label', null, 'Mensagem'), preview));
  if (!s.flow) box.append(h('div', { class: 'hint warn', style: 'margin-top:8px' }, 'Você não está numa branch feature/, fix/ ou hotfix/. Pelo processo, o trabalho começa numa branch da issue.'));
  // Optional: the AI command the dev set up in Settings suggests the fields; the dev reviews before the commit.
  if (state.cfg && state.cfg.aiCommand) {
    let aiBtn = null;
    let asking = false;
    const aiNote = h('span', { class: 'muted' });
    aiBtn = h('button', { class: 'btn', title: 'Manda o diff dos arquivos marcados para o comando de IA de Configurações e preenche os campos. Você revisa antes do commit.', onclick: async () => {
      if (asking) { call('ai:cancel', repo.dir); return; }
      const files = selected();
      if (!files.length) { toast('Marque os arquivos para a IA ler.', true); return; }
      asking = true;
      aiBtn.innerHTML = ''; aiBtn.append(h('span', { class: 'spin' }), ' Pensando... (clique para cancelar)');
      aiNote.textContent = '';
      try {
        const r = await call('ai:suggest', { dir: repo.dir, files, branch: s.branch });
        type.value = r.type; scope.value = r.scope; message.value = r.description; body.value = r.body;
        upd();
        aiNote.textContent = r.cut ? 'Sugestão da IA: revise. O diff era grande e a IA leu só o começo.' : 'Sugestão da IA: revise antes do commit.';
      } catch (e) { if (e.message !== 'Cancelado.' && !/Cancelado\.$/.test(e.message)) toast(e.message, true); }
      finally { asking = false; aiBtn.textContent = '✨ Sugerir com IA'; }
    } }, '✨ Sugerir com IA');
    aiRow.append(aiBtn, aiNote);
  } else aiRow.remove();
  box.append(h('div', { class: 'row', style: 'margin-top:12px' }, commitBtn, h('span', { class: 'spacer' }), discardBtn));
  return () => ({ type: type.value, scope: scope.value, message: message.value, body: body.value, off: checks.filter((x) => !x.checked).map((x) => x.value) });
}

function startDialog(kind, repo, preset) {
  const input = h('input', { type: 'text', placeholder: 'digite o id, parte do nome ou cole o campo Branch do Jira', autocomplete: 'off' });
  const desc = h('input', { type: 'text', placeholder: '3 ou 4 palavras, ex.: ajuste no bolao' });
  const preview = h('div', { class: 'preview mono' }, '...');
  const publish = h('input', { type: 'checkbox', checked: true });
  const others = state.repos.filter((r) => r.dir !== repo.dir).map((r) => ({ r, box: h('input', { type: 'checkbox' }) }));
  const err = h('div', { class: 'err' });
  const title = h('h2');
  const help = h('div', { class: 'hint' });
  const found = h('div', { class: 'hint jira-box' });
  const jiraBox = h('div', { class: 'hint jira-box' });
  let hasAuth = false;
  let asked = '';
  let timer = null;
  const FULL = /^(feature|fix|hotfix)\/([A-Za-z][A-Za-z0-9]+-\d+)/;
  const slug = (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const setKind = (k) => {
    kind = k;
    title.textContent = `Iniciar ${KIND_LABEL[k]}`;
    help.textContent = KIND_HELP[k];
    go2.textContent = `Iniciar ${KIND_LABEL[k]}`;
  };
  const upd = () => {
    const v = input.value.trim();
    const full = FULL.exec(v);
    if (full && full[1] !== kind) setKind(full[1]);
    desc.disabled = Boolean(full);
    const m = /^([A-Za-z][A-Za-z0-9]+-\d+)\s*(.*)$/.exec(v);
    preview.textContent = full ? v : m ? `${kind}/${m[1].toUpperCase()}-${slug(desc.value || m[2]) || '...'}` : `${kind}/DJB-...`;
  };
  // Looks for a branch of this Jira id already in the repositories (here or on GitHub).
  const lookup = async () => {
    const v = input.value.trim();
    const m = FULL.exec(v) || /^([A-Za-z][A-Za-z0-9]+-\d+)/.exec(v);
    const key = m ? (m[2] || m[1]).toUpperCase() : '';
    if (!key) { asked = ''; found.textContent = ''; jiraBox.textContent = ''; return; }
    if (key === asked) return;
    asked = key;
    // With the optional Jira token: read the issue and fill the branch from its Branch field.
    jiraBox.textContent = '';
    if (hasAuth && !FULL.test(v)) {
      jiraBox.append(h('span', { class: 'spin' }), ` Lendo ${key} no Jira...`);
      try {
        const r = await call('jira:issue', key);
        if (asked !== key) return;
        jiraBox.textContent = '';
        jiraBox.append(h('div', null, ext(r.url, r.key), ` · ${r.type} · ${r.status}`), h('div', null, h('strong', null, r.summary)));
        if (r.branch && r.branchKind) {
          input.value = r.branch;
          upd();
          jiraBox.append(h('div', { class: 'ok' }, `✓ Branch do campo Branch do Jira${r.fromParent ? ' (da issue pai)' : ''}.`));
        } else {
          jiraBox.append(h('div', { class: 'warn' }, r.branch ? `O campo Branch "${r.branch}" não segue feature/, fix/ ou hotfix/ + id. Montei pelo título.` : 'O campo Branch está vazio no Jira. Montei pelo título; ajuste a descrição se quiser.'));
          if (kind !== 'hotfix' && r.suggestedKind !== kind) setKind(r.suggestedKind);
          if (!desc.value.trim()) desc.value = r.summary.split(/\s+/).slice(0, 5).join(' ');
          upd();
        }
      } catch (e) {
        if (asked !== key) return;
        jiraBox.textContent = `Jira: ${e.message} Cole o campo Branch ou escreva a descrição.`;
      }
    }
    const typed = input.value.trim();
    found.textContent = '';
    found.append(h('span', { class: 'spin' }), ` Procurando branches de ${key} nos repositórios...`);
    let list = [];
    try { list = await call('branch:find', key); } catch { list = []; }
    if (asked !== key) return;
    found.textContent = '';
    if (!list.length) {
      if (!FULL.test(typed)) found.append('Nenhuma branch dessa issue nos repositórios. Cole o campo Branch do Jira, ou escreva a descrição.');
      return;
    }
    found.append(h('div', null, `Já existe branch de ${key}:`));
    for (const b of list) {
      found.append(h('div', { class: 'row', style: 'margin-top:4px' }, h('span', { class: 'mono' }, b.branch), h('span', { class: 'muted' }, `em ${b.repos.join(', ')}`),
        h('button', { class: 'btn', onclick: () => {
          input.value = b.branch;
          others.forEach((o) => { if (b.repos.includes(o.r.name)) o.box.checked = true; });
          upd();
        } }, 'Usar esta')));
    }
  };
  // ---- autocomplete: branches already in the repositories, and Jira issues when the dev saved the token ----
  const ac = h('div', { class: 'ac', hidden: true });
  let branchList = [];
  call('branch:list').then((l) => { branchList = l; }).catch(() => {});
  let acItems = [];
  let acSel = -1;
  let acTimer = null;
  let acAsk = '';
  const acHide = () => { ac.hidden = true; acItems = []; acSel = -1; };
  const acDraw = (jiraList, jiraNote) => {
    ac.textContent = '';
    const rows = [];
    acItems.forEach((it, i) => {
      if (i === 0 || acItems[i - 1].src !== it.src) rows.push(h('div', { class: 'ac-head' }, it.src === 'branch' ? 'Branches nos repositórios' : 'Issues no Jira'));
      rows.push(h('div', { class: `ac-item${i === acSel ? ' on' : ''}`, onmousedown: (e) => { e.preventDefault(); acChoose(it); } },
        it.src === 'branch'
          ? [h('span', { class: `pill ${it.kind}` }, KIND_LABEL[it.kind]), h('span', { class: 'mono' }, it.branch), h('span', { class: 'muted' }, it.repos.join(', '))]
          : [h('strong', null, it.key), h('span', null, it.summary), h('span', { class: 'muted' }, `${it.type} · ${it.status}`), h('span', { class: it.branch ? 'mono' : 'muted' }, it.branch ? `→ ${it.branch}` : 'sem Branch')]));
    });
    if (jiraNote) rows.push(h('div', { class: 'ac-head' }, jiraNote));
    ac.append(...rows);
    ac.hidden = !rows.length;
  };
  const acRun = async () => {
    const q = input.value.trim();
    if (q.length < 2) { acHide(); return; }
    const ql = q.toLowerCase();
    const branches = branchList.filter((b) => b.branch.toLowerCase().includes(ql) && b.branch !== q).slice(0, 8).map((b) => ({ src: 'branch', ...b }));
    acItems = branches;
    acSel = -1;
    acDraw(null, hasAuth ? 'Buscando no Jira...' : '');
    if (!hasAuth) return;
    acAsk = q;
    let issues = [];
    let note = '';
    try { issues = await call('jira:search', q); } catch (e) { note = `Jira: ${e.message}`; }
    if (acAsk !== q || input.value.trim() !== q) return;
    acItems = [...branches, ...issues.map((x) => ({ src: 'jira', ...x }))];
    acDraw(null, note || (issues.length || branches.length ? '' : 'Nada encontrado.'));
  };
  const acChoose = (it) => {
    acHide();
    if (it.src === 'branch') {
      input.value = it.branch;
      others.forEach((o) => { if (it.repos.includes(o.r.name)) o.box.checked = true; });
    } else if (it.branch && it.branchKind) {
      input.value = it.branch;
    } else {
      input.value = it.key;
      if (it.type && /bug/i.test(it.type) && kind === 'feature') setKind('fix');
      desc.value = it.summary.split(/\s+/).slice(0, 5).join(' ');
    }
    upd();
    asked = '';
    lookup();
    input.focus();
  };
  input.addEventListener('keydown', (e) => {
    if (ac.hidden || !acItems.length) return;
    if (e.key === 'ArrowDown') { acSel = (acSel + 1) % acItems.length; acDraw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { acSel = (acSel - 1 + acItems.length) % acItems.length; acDraw(); e.preventDefault(); }
    else if (e.key === 'Enter' && acSel >= 0) { acChoose(acItems[acSel]); e.preventDefault(); }
    else if (e.key === 'Escape') { acHide(); e.preventDefault(); e.stopPropagation(); }
  });
  input.addEventListener('blur', () => setTimeout(acHide, 150));
  input.addEventListener('input', () => { upd(); clearTimeout(timer); timer = setTimeout(lookup, 400); clearTimeout(acTimer); acTimer = setTimeout(acRun, 300); });
  desc.addEventListener('input', upd);
  const go2 = h('button', { class: 'btn primary', 'data-busy': 'Criando...', onclick: (e) => busy(e.currentTarget, async () => {
    err.textContent = '';
    const dirs = [repo.dir, ...others.filter((o) => o.box.checked).map((o) => o.r.dir)];
    const res = await call('flow:start', { dirs, kind, input: input.value, description: FULL.test(input.value.trim()) ? '' : desc.value, publish: publish.checked });
    const failed = res.filter((x) => x.error);
    if (failed.length) err.textContent = failed.map((x) => `${x.dir.split(/[\\/]/).pop()}: ${x.error}`).join('\n');
    const okList = res.filter((x) => !x.error);
    if (okList.length) toast(okList.map((x) => `${x.dir.split(/[\\/]/).pop()}: ${x.steps.join(' ')}`).join('\n'));
    if (!failed.length) closeModal();
    loadRepos();
    markStale('branches');
    okList.forEach((x) => refreshRepoTab(x.dir));
  }) });
  setKind(kind);
  openModal(
    title, help,
    h('div', { class: 'form', style: 'margin-top:14px' },
      h('label', null, 'Branch ou id'), h('div', { class: 'ac-wrap' }, input, ac), h('label', null, ''), jiraBox, h('label', null, ''), found, h('label', null, 'Descrição'), desc, h('label', null, 'Branch'), preview,
      h('label', null, ''), h('label', { class: 'row' }, publish, 'Publicar no GitHub agora')),
    h('div', { class: 'hint', style: 'margin-top:8px' }, 'Dica: digite o id e o DevFlow preenche pelo campo Branch do Jira (se você salvou o token em Configurações), ou cole o campo Branch da issue. O nome sai igual em todos os repositórios.'),
    others.length ? h('div', { style: 'margin-top:14px' }, h('div', { class: 'hint' }, 'A issue mexe em outros repositórios? Marque e a branch é criada com o mesmo nome em todos:'),
      h('div', { class: 'choices' }, others.map((o) => h('label', null, o.box, o.r.name)))) : null,
    err,
    h('div', { class: 'row', style: 'margin-top:16px' }, h('span', { class: 'spacer' }), h('button', { class: 'btn', onclick: closeModal }, 'Cancelar'), go2));
  if (preset) { input.value = preset; upd(); lookup(); }
  call('jira:auth').then((a) => { hasAuth = a.hasToken; if (hasAuth) { asked = ''; lookup(); } }).catch(() => {});
  input.focus();
}

function finishDialog(repo, s, targets, onDone) {
  const title = h('input', { type: 'text', value: `${s.flow.key} ${s.flow.slug.replace(/-/g, ' ')}`.trim() });
  const draft = h('input', { type: 'checkbox' });
  const out = h('div');
  const btn = h('button', { class: 'btn primary', 'data-busy': 'Abrindo PR...', onclick: (e) => busy(e.currentTarget, async () => {
    const r = await call('flow:finish', { dir: repo.dir, title: title.value, draft: draft.checked });
    out.textContent = '';
    out.append(h('ul', { class: 'steps' }, r.results.map((x) => h('li', null, x.error ? h('span', { class: 'err' }, `${x.base}: ${x.error}`)
      : h('span', null, `${x.existed ? 'Já existia' : 'Aberto'}: `, ext(x.url, `#${x.number} → ${x.base}`))))));
    btn.hidden = true;
    if (onDone) onDone();
    markStale('branches');
  }) }, 'Enviar e abrir PR');
  openModal(
    h('h2', null, `Finalizar ${KIND_LABEL[s.flow.kind]}`),
    h('div', { class: 'hint' }, `Envia os commits de ${s.branch} e abre o PR para ${targets}. Não faz merge.`),
    h('div', { class: 'form', style: 'margin-top:14px' }, h('label', null, 'Título do PR'), title,
      h('label', null, ''), h('label', { class: 'row' }, draft, 'Abrir como rascunho (draft)')),
    h('div', { class: 'hint', style: 'margin-top:8px' }, 'A descrição leva o link do Jira, o checklist do processo e o template de PR do repositório, se houver.'),
    out,
    h('div', { class: 'row', style: 'margin-top:16px' }, h('span', { class: 'spacer' }), h('button', { class: 'btn', onclick: closeModal }, 'Fechar'), btn));
}

// ---------- Branches: one branch, every repository that has it ----------

async function renderBranches(main, t) {
  const filter = h('input', { type: 'text', placeholder: 'filtrar: DJB-123, feature, bolao...', style: 'max-width:320px' });
  const list = h('div', { class: 'slot' });
  let all = [];
  // Cards stay the same element between reloads: open cards, typed titles and scroll are kept.
  const cards = new Map();
  const fetchAll = h('button', { class: 'btn', 'data-busy': 'Buscando...', onclick: (e) => busy(e.currentTarget, async () => {
    await Promise.all(state.repos.map((r) => call('repo:fetch', r.dir).catch(() => null)));
    toast('Novidades do GitHub buscadas em todos os repositórios.');
    await reload();
  }) }, 'Buscar do GitHub em todos');
  const reload = async () => {
    list.classList.add('loading');
    try { all = await call('branches:all'); } catch (e) { toast(e.message, true); return; } finally { list.classList.remove('loading'); }
    for (const b of all) {
      const old = cards.get(b.branch);
      const same = old && old.b.repos.map((r) => r.dir).join('|') === b.repos.map((r) => r.dir).join('|');
      if (same) { old.b = b; if (old.el.open && old.redraw) old.redraw(); } else cards.set(b.branch, branchCard(b));
    }
    for (const k of [...cards.keys()]) if (!all.some((b) => b.branch === k)) cards.delete(k);
    draw();
  };
  main.append(h('div', { class: 'row' }, h('h1', null, 'Branches'), h('span', { class: 'spacer' }), fetchAll, h('button', { class: 'btn', 'data-busy': 'Atualizando...', onclick: (e) => busy(e.currentTarget, reload) }, 'Atualizar')));
  main.append(h('div', { class: 'sub' }, 'Cada branch do fluxo deste computador, com os repositórios que têm ela. Abra uma branch, marque os repositórios e faça a mesma ação em todos. Clique num repositório para abrir em outra aba.'));
  main.append(h('div', { class: 'row' }, filter), list);
  list.append(h('div', { class: 'empty' }, h('span', { class: 'spin' }), ' Lendo as branches dos repositórios...'));
  const draw = () => {
    const q = filter.value.trim().toLowerCase();
    const shown = all.filter((b) => !q || b.branch.toLowerCase().includes(q));
    if (!shown.length) { list.replaceChildren(h('div', { class: 'empty' }, all.length ? 'Nenhuma branch com esse filtro.' : 'Nenhuma branch feature/, fix/ ou hotfix/ neste computador. Inicie uma pela tela do repositório.')); return; }
    list.replaceChildren(...shown.map((b) => cards.get(b.branch).el));
  };
  filter.addEventListener('input', draw);
  t.reload = reload;
  await reload();
}

// One branch: a card that reads its repositories only when opened, and redraws only itself.
function branchCard(b) {
  const item = { b, el: null, redraw: null };
  const body = h('div', null, h('div', { class: 'hint' }, h('span', { class: 'spin' }), ' Lendo...'));
  const head = () => [h('span', { class: `pill ${item.b.kind}` }, KIND_LABEL[item.b.kind]), h('span', { class: 'mono' }, item.b.branch), jiraLink(item.b.key),
    h('span', { class: 'spacer' }), h('span', { class: 'muted' }, `${item.b.repos.length} repositório(s): ${item.b.repos.map((r) => r.name).join(', ')}`)];
  item.redraw = (note) => {
    item.el.classList.add('loading');
    return drawBranch(item, body, note).finally(() => item.el.classList.remove('loading'));
  };
  let loaded = false;
  item.el = section(`branch:${b.branch}`, head(), { open: false, onOpen: () => { if (!loaded) { loaded = true; item.redraw(); } } }, body);
  item.setHead = () => { const sum = item.el.querySelector('summary'); sum.replaceChildren(h('span', { class: 'chev' }), ...head()); };
  return item;
}

async function drawBranch(item, body, note) {
  const b = item.b;
  const states = await Promise.all(b.repos.map((r) => call('branch:state', { dir: r.dir, branch: b.branch }).catch((e) => ({ error: e.message }))));
  body.textContent = '';
  const target = targetsOf(b.kind);
  const rows = b.repos.map((r, i) => ({ r, st: states[i], box: h('input', { type: 'checkbox', checked: true }) }));
  // Only this card is drawn again; the open tabs of these repositories update their cards.
  const refresh = (msg) => { item.redraw(msg); loadRepos(); b.repos.forEach((r) => refreshRepoTab(r.dir)); };
  const situation = (st) => {
    if (st.error) return h('span', { class: 'err' }, st.error);
    const bits = [];
    if (st.current) bits.push(h('span', { class: 'ok' }, 'branch atual'));
    else bits.push(h('span', { class: 'muted' }, `atual: ${st.currentBranch || '-'}`));
    if (!st.remote) bits.push(h('span', { class: 'warn' }, 'não publicada'));
    if (st.ahead) bits.push(h('span', { class: 'warn' }, `${st.ahead} commit(s) para enviar`));
    if (st.behind) bits.push(h('span', { class: 'warn' }, `${st.behind} para baixar`));
    if (st.dirty) bits.push(h('span', { class: 'bad' }, `${st.dirty} alteração(ões) sem commit${st.current ? '' : ` em ${st.currentBranch}`}`));
    if (bits.length === 1 && st.remote) bits.push(h('span', { class: 'muted' }, 'em dia com o GitHub'));
    return h('div', { class: 'row' }, bits.map((x, j) => [j ? ' · ' : '', x]));
  };
  body.append(h('table', null,
    h('thead', null, h('tr', null, h('th', { style: 'width:30px' }, ''), h('th', null, 'Repositório'), h('th', null, 'Situação'), h('th', null, 'PRs'))),
    h('tbody', null, rows.map(({ r, st, box }) => h('tr', null,
      h('td', null, box),
      h('td', null, h('a', { onclick: () => go('repo', r.dir) }, r.name)),
      h('td', null, situation(st)),
      h('td', null, st.prs && st.prs.length ? st.prs.map((p) => h('div', null, prPill(p))) : h('span', { class: 'muted' }, 'sem PR')))))));

  // Runs one action in every checked repository, one after the other, and lists what happened.
  const run = async (label, fn) => {
    const picked = rows.filter((x) => x.box.checked);
    if (!picked.length) throw new Error('Marque pelo menos um repositório.');
    const lines = [];
    for (const x of picked) {
      try { lines.push(h('li', null, h('strong', null, `${x.r.name}: `), (await fn(x)) || 'ok')); } catch (e) { lines.push(h('li', null, h('strong', null, `${x.r.name}: `), h('span', { class: 'err' }, e.message))); }
    }
    refresh(h('div', { class: 'card' }, h('strong', null, label), h('ul', { class: 'steps' }, lines)));
  };
  // The typed PR title survives a redraw of the card.
  const title = h('input', { type: 'text', value: item.title != null ? item.title : `${b.key} ${b.slug.replace(/-/g, ' ')}`.trim(), oninput: () => { item.title = title.value; } });
  const draft = h('input', { type: 'checkbox', checked: Boolean(item.draft), onchange: () => { item.draft = draft.checked; } });
  const allMerged = rows.every((x) => x.st.prs && x.st.prs.length && x.st.prs.some((p) => p.state === 'MERGED') && x.st.prs.every((p) => p.state !== 'OPEN'));
  body.append(h('div', { class: 'row', style: 'margin-top:12px' },
    h('button', { class: 'btn', 'data-busy': 'Trocando...', onclick: (e) => busy(e.currentTarget, () => run('Trocar para a branch', async (x) => { await call('flow:switch', { dir: x.r.dir, branch: b.branch }); return 'agora nesta branch'; })) }, 'Trocar para esta branch'),
    h('button', { class: 'btn', 'data-busy': 'Enviando...', onclick: (e) => busy(e.currentTarget, () => run('Enviar commits', async (x) => { await call('flow:push', { dir: x.r.dir, branch: b.branch }); return 'commits enviados'; })) }, 'Enviar commits'),
    h('span', { class: 'spacer' }),
    allMerged ? h('button', { class: 'btn', title: 'Os PRs já têm merge: apaga a branch deste computador', 'data-busy': 'Fechando...', onclick: (e) => busy(e.currentTarget, async () => {
      const picked = rows.filter((x) => x.box.checked);
      if (!picked.length) throw new Error('Marque pelo menos um repositório.');
      const fails = [];
      for (const x of picked) { try { await call('flow:close', { dir: x.r.dir, branch: b.branch }); } catch (err) { fails.push(`${x.r.name}: ${err.message}`); } }
      loadRepos();
      picked.forEach((x) => refreshRepoTab(x.r.dir));
      if (!fails.length && picked.length === rows.length) { item.el.classList.add('gone'); setTimeout(() => item.el.remove(), 250); toast(`Branch ${b.branch} fechada.`); return; }
      const closed = picked.filter((x) => !fails.some((f) => f.startsWith(`${x.r.name}:`))).map((x) => x.r.dir);
      b.repos = b.repos.filter((r) => !closed.includes(r.dir));
      item.setHead();
      if (fails.length) toast(fails.join('\n'), true);
      item.redraw();
    }) }, 'Fechar (merge feito)') : null));
  body.append(h('div', { class: 'form', style: 'margin-top:12px' }, h('label', null, 'Título do PR'), title, h('label', null, ''), h('label', { class: 'row' }, draft, 'Abrir como rascunho (draft)')));
  body.append(h('div', { class: 'row', style: 'margin-top:10px' },
    h('span', { class: 'hint' }, `Finalizar envia os commits e abre o PR para a ${target} em cada repositório marcado. Não faz merge.`),
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn primary', 'data-busy': 'Abrindo PRs...', onclick: (e) => busy(e.currentTarget, () => run(`Finalizar: PR para a ${target}`, async (x) => {
      const r = await call('flow:finish', { dir: x.r.dir, branch: b.branch, title: title.value, draft: draft.checked });
      return h('span', null, r.results.map((y) => (y.error ? h('span', { class: 'err' }, `${y.base}: ${y.error} `) : h('span', null, `${y.existed ? 'já existia' : 'aberto'} `, ext(y.url, `#${y.number} → ${y.base}`), ' '))));
    })) }, `Finalizar em todos: abrir PR para a ${target}`)));
  const missing = state.repos.filter((r) => !b.repos.some((x) => x.dir === r.dir));
  if (missing.length) {
    const pick = h('select', { style: 'max-width:260px' }, missing.map((r) => h('option', { value: r.dir }, r.name)));
    body.append(h('div', { class: 'row', style: 'margin-top:12px' }, h('span', { class: 'hint' }, 'Precisa mexer em outro repositório nesta issue?'), pick,
      h('button', { class: 'btn', 'data-busy': 'Criando...', onclick: (e) => busy(e.currentTarget, async () => {
        const res = await call('flow:start', { dirs: [pick.value], kind: b.kind, input: b.branch, description: '', publish: true });
        if (res[0].error) throw new Error(res[0].error);
        toast(res[0].steps.join(' '));
        const r = state.repos.find((x) => x.dir === pick.value);
        b.repos.push({ dir: pick.value, name: r ? r.name : pick.value, current: true });
        item.setHead();
        refresh();
      }) }, 'Criar esta branch nele')));
  }
  if (note) body.append(note);
}

// ---------- updates ----------

// Downloads and installs the new version (Windows: one click; the app closes and opens again).
async function runUpdate() {
  const r = await call('update:install');
  if (r.command) {
    openModal(h('h2', null, 'Atualizar o DevFlow'), h('div', { class: 'hint' }, r.note), h('div', { class: 'preview mono', style: 'margin-top:10px' }, r.command),
      h('div', { class: 'row', style: 'margin-top:16px' }, h('span', { class: 'spacer' }), h('button', { class: 'btn', onclick: closeModal }, 'Fechar')));
  } else toast(r.note);
}

function updateButton() {
  return h('button', { class: 'btn primary', 'data-busy': 'Baixando...', onclick: (e) => busy(e.currentTarget, runUpdate) }, 'Atualizar agora');
}

function drawUpdate() {
  const box = $('updbox');
  const u = state.upd;
  box.textContent = '';
  box.hidden = !(u && u.available);
  if (box.hidden) return;
  box.append(h('div', null, h('strong', null, `DevFlow ${u.latest} disponível`)), h('div', { class: 'hint' }, `Você está na ${u.current}.`),
    u.packaged || u.source ? updateButton() : h('div', { class: 'hint' }, 'Rodando pelo código: use git pull e npm install.'),
    h('a', { onclick: () => go('settings') }, 'O que mudou'));
  for (const t of tabs) if (t.kind === 'settings' && t.loaded && state.tab !== t.id) t.stale = true;
}

// ---------- settings ----------

async function renderSettings(main) {
  const c = state.cfg || await call('config:get');
  main.append(h('h1', null, 'Configurações'), h('div', { class: 'sub' }, 'Ficam só neste computador.'));

  const u = state.upd || await call('update:get').catch(() => ({}));
  const verState = h('div');
  const drawVer = (x) => {
    verState.textContent = '';
    // Element.append writes null as the text "null": only real nodes go in.
    const add = (...kids) => verState.append(...kids.filter((k) => k != null && k !== false));
    if (x.error) add(h('div', { class: 'warn' }, `Não deu para ver as versões: ${x.error}`));
    else if (x.available) {
      add(h('div', { class: 'ok' }, `Versão ${x.latest} disponível.`), x.notes ? h('div', { class: 'preview', style: 'margin-top:6px' }, x.notes) : null,
        x.asset || x.source ? null : h('div', { class: 'warn' }, 'A versão nova não tem instalador para o seu sistema.'),
        (x.packaged && x.asset) || x.source ? h('div', { style: 'margin-top:8px' }, updateButton()) : null,
        x.packaged || x.source ? null : h('div', { class: 'hint' }, 'Este DevFlow roda pelo código: para atualizar, use git pull e npm install.'));
    } else if (x.latest) add(h('div', { class: 'muted' }, 'Você está na versão mais nova.'));
  };
  drawVer(u);
  main.append(h('div', { class: 'card' }, h('div', { class: 'row' }, h('strong', null, `DevFlow ${u.current || ''}`), h('span', { class: 'spacer' }),
    h('button', { class: 'btn', 'data-busy': 'Verificando...', onclick: (e) => busy(e.currentTarget, async () => { state.upd = await call('update:check'); drawVer(state.upd); drawUpdate(); }) }, 'Verificar atualização')),
  h('div', { class: 'hint' }, 'O DevFlow confere sozinho a cada 4 horas se saiu versão nova no GitHub e avisa aqui e no menu à esquerda.'), verState));

  const ghBox = h('div', { class: 'card' }, h('strong', null, 'GitHub desta máquina'), h('div', { class: 'hint' }, h('span', { class: 'spin' }), ' Verificando git e gh...'));
  main.append(ghBox);
  call('github:check').then((g) => {
    state.gh = g;
    ghBox.lastChild.remove();
    const line = (ok, text) => h('div', null, h('span', { class: ok ? 'ok' : 'bad' }, ok ? '✓ ' : '✗ '), text);
    ghBox.append(line(Boolean(g.git), g.git || 'Git não encontrado. Instale em https://git-scm.com'));
    ghBox.append(line(Boolean(g.gh), g.gh || 'GitHub CLI (gh) não encontrado. Instale em https://cli.github.com'));
    if (g.gh) ghBox.append(line(g.loggedIn, g.loggedIn ? `Logado como @${g.login}` : 'gh sem login'));
    if (g.loggedIn && g.org) ghBox.append(line(g.orgAccess, g.orgAccess ? `Acesso à ${g.org}` : `Sua conta do GitHub não tem acesso à ${g.org}. Peça acesso ao admin da organização.`));
    if (g.gh && !g.loggedIn) {
      ghBox.append(h('div', { class: 'row', style: 'margin-top:10px' },
        h('button', { class: 'btn blue', onclick: () => call('github:login') }, 'Fazer login no GitHub'),
        h('span', { class: 'hint' }, 'Abre um terminal com "gh auth login". Escolha GitHub.com, HTTPS e "Login with a web browser". Depois volte e clique em Verificar.'),
        h('button', { class: 'btn', onclick: () => render() }, 'Verificar')));
    }
    $('who').textContent = g.loggedIn ? `@${g.login}` : 'GitHub sem login';
  });

  const folders = [...(c.folders || [])];
  const list = h('div');
  const drawFolders = () => {
    list.textContent = '';
    if (!folders.length) list.append(h('div', { class: 'empty' }, 'Nenhuma pasta. Adicione a pasta onde estão os clones (ex.: C:\\dev\\provtech).'));
    folders.forEach((f, i) => list.append(h('div', { class: 'row' }, h('span', { class: 'mono' }, f), h('button', { class: 'link', title: 'Remover', onclick: () => { folders.splice(i, 1); drawFolders(); } }, '✕'))));
  };
  drawFolders();
  const add = h('button', { class: 'btn', onclick: async () => { const p = await call('folder:pick'); if (p && !folders.includes(p)) { folders.push(p); drawFolders(); } } }, 'Adicionar pasta');
  main.append(h('div', { class: 'card' }, h('strong', null, 'Pastas dos repositórios'),
    h('div', { class: 'hint' }, 'O DevFlow mostra os repositórios da TechLins que estão nessas pastas (ou a própria pasta, se for um repositório). Repositórios de outras contas ou organizações não aparecem.'), list, h('div', { style: 'margin-top:8px' }, add)));

  const mainB = h('input', { type: 'text', value: c.main });
  const devB = h('input', { type: 'text', value: c.develop });
  const remote = h('input', { type: 'text', value: c.remote });
  const every = h('input', { type: 'text', value: String(c.checkEveryMin), style: 'width:80px' });
  const notify = h('input', { type: 'checkbox', checked: c.notify });
  const jira = h('input', { type: 'text', value: c.jiraUrl, placeholder: 'https://suaempresa.atlassian.net' });
  main.append(h('div', { class: 'card' }, h('strong', null, 'Fluxo e avisos'),
    h('div', { class: 'form', style: 'margin-top:10px' },
      h('label', null, 'Jira (links)'), jira,
      h('label', null, 'Branch de produção'), mainB, h('label', null, 'Branch de integração'), devB, h('label', null, 'Remoto'), remote,
      h('label', null, 'Verificar PRs a cada'), h('div', { class: 'row' }, every, ' minutos'),
      h('label', null, ''), h('label', { class: 'row' }, notify, 'Notificar quando chegar PR para eu revisar'))));
  const jiraEmail = h('input', { type: 'text', placeholder: 'seu e-mail do Jira' });
  const jiraToken = h('input', { type: 'password', placeholder: 'cole o token de API' });
  const jiraField = h('input', { type: 'text', value: c.jiraBranchField || 'customfield_10436' });
  const jiraState = h('div', { class: 'hint' });
  call('jira:auth').then((a) => {
    jiraEmail.value = a.email;
    if (a.hasToken) { jiraToken.placeholder = 'token salvo (deixe vazio para manter)'; jiraState.textContent = 'Token salvo neste computador.'; }
    if (!a.canEncrypt) jiraState.textContent = 'Este sistema não tem cofre de senhas: o token não pode ser salvo.';
  }).catch(() => {});
  const saveJira = () => ((jiraEmail.value.trim() || jiraToken.value.trim()) ? call('jira:setAuth', { email: jiraEmail.value, token: jiraToken.value }) : Promise.resolve());
  main.append(section('jira-token', [h('strong', null, 'Jira: preencher a branch pelo id'), h('span', { class: 'pill' }, 'opcional')], { open: false },
    h('div', { class: 'hint' }, 'Sem isso o DevFlow funciona igual: você cola o campo Branch da issue. Com o seu e-mail e token do Jira, ao digitar o id em Iniciar ele lê o campo Branch, o título, o tipo e o status da issue. Só leitura. O token é criado em ',
      ext('https://id.atlassian.com/manage-profile/security/api-tokens', 'id.atlassian.com → Tokens de API'), ' e fica guardado criptografado só neste computador.'),
    h('div', { class: 'form', style: 'margin-top:10px' },
      h('label', null, 'E-mail'), jiraEmail, h('label', null, 'Token de API'), jiraToken, h('label', null, 'Campo Branch'), jiraField),
    h('div', { class: 'row', style: 'margin-top:10px' },
      h('button', { class: 'btn', 'data-busy': 'Testando...', onclick: (e) => busy(e.currentTarget, async () => {
        state.cfg = await call('config:set', { jiraUrl: jira.value.trim(), jiraBranchField: jiraField.value.trim() });
        await saveJira();
        jiraToken.value = '';
        const me = await call('jira:test');
        jiraState.textContent = `✓ Conectado como ${me.name || me.email}.`;
      }) }, 'Testar conexão'),
      h('button', { class: 'btn danger', onclick: (e) => busy(e.currentTarget, async () => {
        await call('jira:setAuth', { email: '', token: '' });
        jiraEmail.value = ''; jiraToken.value = ''; jiraToken.placeholder = 'cole o token de API';
        jiraState.textContent = 'Token apagado deste computador.';
      }) }, 'Apagar token'), jiraState)));

  const aiCmd = h('input', { type: 'text', value: c.aiCommand || '', placeholder: 'ex.: claude -p   ou   ollama run llama3' });
  main.append(section('ai-command', [h('strong', null, 'IA: sugerir a mensagem do commit'), h('span', { class: 'pill' }, 'opcional')], { open: Boolean(c.aiCommand) },
    h('div', { class: 'hint' }, 'Deixe vazio para não usar. Com um comando, aparece o botão "Sugerir com IA" em Alterações: o DevFlow manda o diff dos arquivos marcados para a IA que você já usa no terminal e preenche Tipo, Escopo, Descrição e Corpo. Você revisa antes do commit. O DevFlow não guarda chave de IA.'),
    h('div', { class: 'form', style: 'margin-top:10px' }, h('label', null, 'Comando de IA'), aiCmd),
    h('div', { class: 'hint' }, 'Exemplos: Claude Code: claude -p · Ollama (roda no seu PC): ollama run llama3 · Outra IA de terminal que leia o texto pela entrada padrão e responda no terminal.'),
    h('div', { class: 'hint warn' }, 'O diff é código da empresa: com IA na nuvem (Claude, Copilot...) ele sai do seu PC. Com IA local (Ollama) não sai. Use só a IA que a empresa liberou.')));

  const devTeam = h('input', { type: 'text', value: c.devopsTeam || '', placeholder: 'opcional, ex.: devops' });
  const autoSync = h('input', { type: 'checkbox', checked: Boolean(c.autoSync) });
  const devState = h('div', { class: 'hint' }, 'Você pode levar a main para a develop nos repositórios em que é devops: o card aparece no Início.');
  // Devops only: the section is added only after GitHub confirms the permission; for the others nothing appears.
  const devSlot = h('div');
  call('sync:can').then((can) => { if (can) devSlot.append(devSection); }).catch(() => {});
  main.append(devSlot);
  const devSection = (section('devops', [h('strong', null, 'Devops: levar a main para a develop'), h('span', { class: 'pill' }, 'só devops')], { open: false },
    h('div', { class: 'hint' }, 'Depois que um hotfix/ ou release/ entra na main, o devops faz o merge da main direto na develop, sem PR. Quem pode: admin ou maintain no repositório da TechLins; com o time preenchido, só quem é do time no GitHub. A conta precisa poder passar pela proteção (bypass) da develop.'),
    h('div', { class: 'form', style: 'margin-top:10px' }, h('label', null, 'Time do devops'), devTeam,
      h('label', null, ''), h('label', { class: 'row' }, autoSync, 'Fazer sozinho: ao ver hotfix ou release novos na main, faz o merge na develop e avisa (a cada 10 minutos)')),
    devState));

  main.append(h('div', { class: 'row', style: 'margin-top:16px' }, h('span', { class: 'spacer' }),
    h('button', { class: 'btn primary', onclick: (e) => busy(e.currentTarget, async () => {
      state.cfg = await call('config:set', { folders, main: mainB.value.trim(), develop: devB.value.trim(), remote: remote.value.trim(), jiraUrl: jira.value.trim(), jiraBranchField: jiraField.value.trim(), checkEveryMin: Number(every.value), notify: notify.checked, aiCommand: aiCmd.value.trim(), devopsTeam: devTeam.value.trim(), autoSync: autoSync.checked });
      await saveJira();
      jiraToken.value = '';
      toast('Configurações salvas.');
      loadRepos();
    }) }, 'Salvar')));
}

// ---------- start ----------

(async function init() {
  try { state.cfg = await call('config:get'); } catch { state.cfg = {}; }
  try { state.inbox = await call('inbox:get'); } catch { /* the app sends it when ready */ }
  call('update:get').then((u) => { state.upd = u; drawUpdate(); }).catch(() => {});
  // The tabs of the last time (read before opening any tab, which saves the list).
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('tabs') || 'null'); } catch { saved = null; }
  updateBadge();
  call('github:check').then((g) => { state.gh = g; $('who').textContent = g.loggedIn ? `@${g.login}` : 'GitHub sem login'; if (!g.loggedIn) go('settings'); });
  await loadRepos();
  // Same order as the last time (the dev can drag the tabs); Início is always there.
  for (const x of (saved && saved.list) || []) {
    if (!TAB_TITLE[x.kind] && x.kind !== 'repo') continue;
    if (x.kind === 'repo' && !state.repos.some((r) => r.dir === x.dir)) continue;
    openTab(x.kind, x.dir, { focus: false });
  }
  if (!findTab('home')) { openTab('home', null, { focus: false }); tabs.unshift(tabs.pop()); drawTabs(); }
  if (!(state.cfg.folders && state.cfg.folders.length)) { go('settings'); return; }
  activate(tabs.find((t) => saved && t.id === saved.active) || findTab('home'));
})();
