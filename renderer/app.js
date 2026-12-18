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
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}

async function call(name, arg) {
  const r = await devflow.call(name, arg);
  if (!r.ok) throw new Error(r.error);
  return r.data;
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

function ext(url, text) { return h('a', { onclick: () => call('open:url', url) }, text); }

function closeModal() { $('modal').hidden = true; $('dialog').textContent = ''; }
function openModal(...kids) { const d = $('dialog'); d.textContent = ''; d.append(...kids); $('modal').hidden = false; }
$('modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

// ---------- navigation ----------

function go(view, dir) {
  state.view = view;
  state.dir = dir || null;
  document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('on', b.dataset.view === view));
  renderRepoList();
  render();
}
document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));
$('reload').addEventListener('click', () => loadRepos());
devflow.on('nav', (v) => go(v));
devflow.on('inbox', (b) => { state.inbox = b; updateBadge(); if (state.view === 'review') render(); });

function updateBadge() {
  const n = state.inbox && state.inbox.count ? state.inbox.count : 0;
  $('nbadge').hidden = !n;
  $('nbadge').textContent = n;
  document.title = n ? `(${n}) DevFlow` : 'DevFlow';
}

function render() {
  main.textContent = '';
  if (state.view === 'review') return renderReview();
  if (state.view === 'settings') return renderSettings();
  if (state.view === 'repo') return renderRepo();
  return undefined;
}

// ---------- repositories list ----------

async function loadRepos() {
  try { state.repos = await call('repos:list'); } catch (e) { toast(e.message, true); state.repos = []; }
  renderRepoList();
  if (state.view === 'repo') render();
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

// ---------- Revisar PRs ----------

function renderReview() {
  const b = state.inbox;
  const refresh = h('button', { class: 'btn', 'data-busy': 'Verificando...', onclick: (e) => busy(e.currentTarget, async () => { state.inbox = await call('inbox:check'); updateBadge(); render(); }) }, 'Verificar agora');
  main.append(h('div', { class: 'row' }, h('h1', null, 'Revisar PRs'), h('span', { class: 'spacer' }), refresh));
  main.append(h('div', { class: 'sub' }, 'PRs abertos com revisão pedida a você ou ao seu time, e os seus PRs. O DevFlow verifica sozinho e avisa quando chega um novo.'));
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
          h('td', null, ext(p.url, `#${p.number} ${p.title}`), flowInfo ? h('div', { class: 'hint' }, 'Jira: ', jiraLink(flowInfo[2].toUpperCase())) : null),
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
  fix: 'Bug. Sai da main; ao finalizar, abre o PR para a develop.',
  hotfix: 'Bug crítico em produção, só por decisão do PO. Sai da main; ao finalizar, abre dois PRs: para a main e para a develop.',
};

async function renderRepo() {
  const repo = state.repos.find((r) => r.dir === state.dir);
  if (!repo) { go('review'); return; }
  let s;
  try { s = await call('repo:status', repo.dir); } catch (e) { main.append(h('div', { class: 'err' }, e.message)); return; }
  Object.assign(repo, s);
  renderRepoList();
  if (state.view !== 'repo' || state.dir !== repo.dir) return;
  main.textContent = '';
  const c = state.cfg || {};
  const refresh = () => render();

  // Header
  const fetchBtn = h('button', { class: 'btn', 'data-busy': 'Buscando...', onclick: (e) => busy(e.currentTarget, async () => { await call('repo:fetch', repo.dir); toast('Novidades do GitHub buscadas.'); refresh(); }) }, 'Buscar do GitHub');
  main.append(h('div', { class: 'row' }, h('h1', null, repo.name), h('span', { class: 'spacer' }), fetchBtn,
    h('button', { class: 'btn', onclick: () => call('repo:open', repo.dir) }, 'Pasta'),
    h('button', { class: 'btn', onclick: () => call('repo:terminal', repo.dir).catch((e) => toast(e.message, true)) }, 'Terminal'),
    h('button', { class: 'btn', onclick: () => call('repo:code', repo.dir).catch((e) => toast(e.message, true)) }, 'VS Code'),
    repo.full ? h('button', { class: 'btn', onclick: () => call('open:url', `https://github.com/${repo.full}`) }, 'Ver no GitHub') : null));
  const sync = s.upstream ? `${s.ahead ? `${s.ahead} para enviar` : ''}${s.ahead && s.behind ? ' · ' : ''}${s.behind ? `${s.behind} para baixar` : ''}` || 'em dia com o GitHub' : 'não publicada';
  const mainName = c.main || 'main';
  main.append(h('div', { class: 'sub row' }, 'Branch atual:', h('span', { class: 'mono' }, s.branch || '(nenhuma)'),
    s.flow ? h('span', { class: `pill ${s.flow.kind}` }, KIND_LABEL[s.flow.kind]) : null, h('span', { class: 'muted' }, `· ${sync}`),
    s.behind ? h('button', { class: 'btn', 'data-busy': 'Baixando...', onclick: (e) => busy(e.currentTarget, async () => { await call('flow:pull', repo.dir); toast('Commits baixados.'); refresh(); }) }, `Baixar ${s.behind} commit(s)`) : null,
    s.branch !== mainName ? h('button', { class: 'btn', onclick: (e) => busy(e.currentTarget, async () => { await call('flow:switch', { dir: repo.dir, branch: mainName }); refresh(); }) }, `Ir para a ${mainName}`) : null));

  // Start
  main.append(h('div', { class: 'card' },
    h('div', { class: 'row' }, h('strong', null, 'Iniciar'), h('span', { class: 'hint' }, 'Cria a branch a partir da main com o id do Jira e publica no GitHub.')),
    h('div', { class: 'row', style: 'margin-top:10px' }, ['feature', 'fix', 'hotfix'].map((k) =>
      h('button', { class: 'btn kind', onclick: () => startDialog(k, repo) }, `Iniciar ${KIND_LABEL[k]}`)))));

  // Current flow branch
  if (s.flow) {
    const targets = s.flow.kind === 'hotfix' ? `${c.main || 'main'} e ${c.develop || 'develop'}` : (c.develop || 'develop');
    const prBox = h('div', { class: 'hint' }, h('span', { class: 'spin' }), ' Procurando PRs...');
    main.append(h('div', { class: 'card' },
      h('div', { class: 'row' }, h('strong', null, `${KIND_LABEL[s.flow.kind]} `), jiraLink(s.flow.key), h('span', { class: 'mono muted' }, s.branch)),
      h('div', { class: 'row', style: 'margin-top:10px' },
        h('button', { class: 'btn', 'data-busy': 'Enviando...', disabled: Boolean(s.files.length), title: s.files.length ? 'Faça o commit antes' : '', onclick: (e) => busy(e.currentTarget, async () => { await call('flow:push', repo.dir); toast('Commits enviados ao GitHub.'); refresh(); }) }, 'Enviar commits'),
        h('button', { class: 'btn', 'data-busy': 'Atualizando...', disabled: Boolean(s.files.length), onclick: (e) => busy(e.currentTarget, async () => { const r = await call('flow:update', repo.dir); toast(r.note); refresh(); }) }, `Atualizar com a ${c.main || 'main'}`),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn primary', disabled: Boolean(s.files.length), title: s.files.length ? 'Faça o commit antes' : '', onclick: () => finishDialog(repo, s, targets) }, `Finalizar: abrir PR para ${targets}`)),
      h('div', { class: 'hint', style: 'margin-top:8px' }, 'Finalizar não faz merge: abre o PR, e o merge é do PO no corte. Ao mover o card para Pronto para Teste, comente na issue as Notas para o QA e de deploy.'),
      prBox));
    call('repo:branches', repo.dir).then((list) => {
      const mineB = list.find((b) => b.branch === s.branch);
      prBox.textContent = '';
      if (!mineB || !mineB.prs.length) { prBox.append('Ainda sem PR.'); return; }
      prBox.append(h('div', { class: 'row', style: 'margin-top:8px' }, mineB.prs.map((p) => h('span', null, ext(p.url, `#${p.number} → ${p.baseRefName}`), ' ', h('span', { class: `pill ${p.state}` }, p.state === 'OPEN' ? 'aberto' : p.state === 'MERGED' ? 'merge feito' : 'fechado')))));
    }).catch(() => { prBox.textContent = ''; });
  }

  // Changes and commit
  const changes = h('div', { class: 'card' });
  main.append(changes);
  renderChanges(changes, repo, s);

  // My flow branches
  const mineBox = h('div', { class: 'card' }, h('strong', null, 'Minhas branches do fluxo'), h('div', { class: 'hint' }, h('span', { class: 'spin' }), ' Lendo...'));
  main.append(mineBox);
  call('repo:branches', repo.dir).then((list) => {
    mineBox.lastChild.remove();
    if (!list.length) { mineBox.append(h('div', { class: 'empty' }, 'Nenhuma branch feature/, fix/ ou hotfix/ neste computador.')); return; }
    mineBox.append(h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'Branch'), h('th', null, 'Jira'), h('th', null, 'PRs'), h('th', null, ''))),
      h('tbody', null, list.map((b) => {
        const merged = b.prs.length && b.prs.every((p) => p.state !== 'OPEN') && b.prs.some((p) => p.state === 'MERGED');
        return h('tr', null,
          h('td', { class: 'mono' }, b.branch, b.branch === s.branch ? h('span', { class: 'muted' }, ' (atual)') : null),
          h('td', null, jiraLink(b.key)),
          h('td', null, b.prs.length ? b.prs.map((p) => h('div', null, ext(p.url, `#${p.number} → ${p.baseRefName}`), ' ', h('span', { class: `pill ${p.state}` }, p.state === 'OPEN' ? 'aberto' : p.state === 'MERGED' ? 'merge feito' : 'fechado'))) : h('span', { class: 'muted' }, 'sem PR')),
          h('td', null, h('div', { class: 'row' },
            b.branch !== s.branch ? h('button', { class: 'btn', onclick: (e) => busy(e.currentTarget, async () => { await call('flow:switch', { dir: repo.dir, branch: b.branch }); refresh(); }) }, 'Trocar') : null,
            merged ? h('button', { class: 'btn', title: 'Os PRs já têm merge: volta para a main e apaga a branch deste computador', onclick: (e) => busy(e.currentTarget, async () => { const r = await call('flow:close', { dir: repo.dir, branch: b.branch }); toast(r.note); loadRepos(); }) }, 'Fechar') : null)));
      }))));
  }).catch((e) => { mineBox.lastChild.textContent = e.message; });
}

function renderChanges(box, repo, s) {
  box.append(h('div', { class: 'row' }, h('strong', null, `Alterações (${s.files.length})`)));
  if (!s.files.length) { box.append(h('div', { class: 'empty' }, 'Nenhuma alteração. Edite no seu editor; o DevFlow mostra aqui para o commit.')); return; }
  const checks = s.files.map((f) => h('input', { type: 'checkbox', checked: true, value: f.path }));
  box.append(h('div', { class: 'files', style: 'margin-top:8px' }, s.files.map((f, i) =>
    h('label', null, checks[i], h('span', { class: `fstate ${f.state}` }, f.state === '?' ? '+' : f.state), h('span', { class: 'mono' }, f.path)))));
  const selected = () => checks.filter((x) => x.checked).map((x) => x.value);

  const type = h('select', null, [['feat', 'feat: funcionalidade'], ['fix', 'fix: correção'], ['refactor', 'refactor'], ['style', 'style'], ['test', 'test'], ['docs', 'docs'], ['chore', 'chore'], ['perf', 'perf'], ['build', 'build'], ['ci', 'ci']]
    .map(([v, t]) => h('option', { value: v, selected: v === (s.flow && s.flow.kind !== 'feature' ? 'fix' : 'feat') }, t)));
  const scope = h('input', { type: 'text', placeholder: 'ex.: bolao (opcional)' });
  const message = h('input', { type: 'text', placeholder: 'o que mudou, em português' });
  const body = h('textarea', { placeholder: 'Detalhes (opcional)' });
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
    render();
  }) }, `Commit em ${s.branch || 'HEAD'}`);
  const discardBtn = h('button', { class: 'btn danger', onclick: (e) => busy(e.currentTarget, async () => {
    const r = await call('flow:discard', { dir: repo.dir, files: selected() });
    if (!r.canceled) { toast('Alterações descartadas.'); render(); }
  }) }, 'Descartar selecionados');
  box.append(h('div', { class: 'form', style: 'margin-top:12px' },
    h('label', null, 'Tipo'), type, h('label', null, 'Escopo'), scope, h('label', null, 'Descrição'), message, h('label', null, 'Corpo'), body,
    h('label', null, 'Mensagem'), preview));
  if (!s.flow) box.append(h('div', { class: 'hint warn', style: 'margin-top:8px' }, 'Você não está numa branch feature/, fix/ ou hotfix/. Pelo processo, o trabalho começa numa branch da issue.'));
  box.append(h('div', { class: 'row', style: 'margin-top:12px' }, commitBtn, h('span', { class: 'spacer' }), discardBtn));
}

function startDialog(kind, repo) {
  const input = h('input', { type: 'text', placeholder: 'DJB-123 ou o campo Branch do Jira' });
  const desc = h('input', { type: 'text', placeholder: '3 ou 4 palavras, ex.: ajuste no bolao' });
  const preview = h('div', { class: 'preview mono' }, '...');
  const publish = h('input', { type: 'checkbox', checked: true });
  const others = state.repos.filter((r) => r.dir !== repo.dir).map((r) => ({ r, box: h('input', { type: 'checkbox' }) }));
  const err = h('div', { class: 'err' });
  const title = h('h2');
  const help = h('div', { class: 'hint' });
  const jiraBox = h('div', { class: 'hint jira-box' });
  let jiraBranch = ''; // the issue's Branch field, when the input is just its id
  let asked = '';
  let timer = null;
  let hasAuth = false;
  const slug = (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const setKind = (k) => {
    kind = k;
    title.textContent = `Iniciar ${KIND_LABEL[k]}`;
    help.textContent = KIND_HELP[k];
    go2.textContent = `Iniciar ${KIND_LABEL[k]}`;
  };
  const upd = () => {
    const v = input.value.trim();
    const full = /^(feature|fix|hotfix)\//.test(v) || Boolean(jiraBranch);
    desc.disabled = full;
    const m = /^([A-Za-z][A-Za-z0-9]+-\d+)\s*(.*)$/.exec(v);
    preview.textContent = jiraBranch || (/^(feature|fix|hotfix)\//.test(v) ? v : m ? `${kind}/${m[1].toUpperCase()}-${slug(desc.value || m[2]) || '...'}` : `${kind}/DJB-...`);
  };
  const lookup = async () => {
    const v = input.value.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(v)) { asked = ''; jiraBox.textContent = ''; return; }
    if (v === asked) return;
    asked = v;
    if (!hasAuth) {
      jiraBox.textContent = '';
      jiraBox.append('Para preencher a branch pelo Jira, informe seu e-mail e token do Jira em ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); closeModal(); go('settings'); } }, 'Configurações'), '.');
      return;
    }
    jiraBox.textContent = '';
    jiraBox.append(h('span', { class: 'spin' }), ` Lendo ${v} no Jira...`);
    let r;
    try { r = await call('jira:issue', v); } catch (e) {
      if (asked !== v) return;
      jiraBox.textContent = `${e.message} Você pode digitar a descrição à mão.`;
      return;
    }
    if (asked !== v || input.value.trim().toUpperCase() !== v) return;
    jiraBox.textContent = '';
    jiraBox.append(h('div', null, ext(r.url, r.key), ` · ${r.type} · ${r.status}`), h('div', null, h('strong', null, r.summary)));
    if (r.branch && r.branchKind) {
      jiraBranch = r.branch;
      if (r.branchKind !== kind) setKind(r.branchKind);
      jiraBox.append(h('div', { class: 'ok' }, `✓ Branch do campo Branch do Jira${r.fromParent ? ' (da issue pai)' : ''}.`));
    } else {
      if (r.branch) jiraBox.append(h('div', { class: 'warn' }, `O campo Branch "${r.branch}" não segue feature/, fix/ ou hotfix/ + id. Montei pelo título.`));
      else jiraBox.append(h('div', { class: 'warn' }, 'O campo Branch está vazio no Jira. Montei pelo título; ajuste a descrição se quiser.'));
      if (kind !== 'hotfix' && r.suggestedKind !== kind) setKind(r.suggestedKind);
      if (!desc.value.trim()) desc.value = r.summary.split(/\s+/).slice(0, 5).join(' ');
    }
    upd();
  };
  input.addEventListener('input', () => {
    jiraBranch = '';
    upd();
    clearTimeout(timer);
    timer = setTimeout(lookup, 400);
  });
  desc.addEventListener('input', upd);
  const go2 = h('button', { class: 'btn primary', 'data-busy': 'Criando...', onclick: (e) => busy(e.currentTarget, async () => {
    err.textContent = '';
    const dirs = [repo.dir, ...others.filter((o) => o.box.checked).map((o) => o.r.dir)];
    const res = await call('flow:start', { dirs, kind, input: jiraBranch || input.value, description: jiraBranch ? '' : desc.value, publish: publish.checked });
    const failed = res.filter((x) => x.error);
    if (failed.length) err.textContent = failed.map((x) => `${x.dir.split(/[\\/]/).pop()}: ${x.error}`).join('\n');
    const okList = res.filter((x) => !x.error);
    if (okList.length) toast(okList.map((x) => `${x.dir.split(/[\\/]/).pop()}: ${x.steps.join(' ')}`).join('\n'));
    if (!failed.length) closeModal();
    loadRepos();
  }) });
  setKind(kind);
  openModal(
    title, help,
    h('div', { class: 'form', style: 'margin-top:14px' },
      h('label', null, 'Id do Jira'), input, h('label', null, ''), jiraBox, h('label', null, 'Descrição'), desc, h('label', null, 'Branch'), preview,
      h('label', null, ''), h('label', { class: 'row' }, publish, 'Publicar no GitHub agora')),
    others.length ? h('div', { style: 'margin-top:14px' }, h('div', { class: 'hint' }, 'A issue mexe em outros repositórios? A branch tem o mesmo nome em todos:'),
      h('div', { class: 'choices' }, others.map((o) => h('label', null, o.box, o.r.name)))) : null,
    err,
    h('div', { class: 'row', style: 'margin-top:16px' }, h('span', { class: 'spacer' }), h('button', { class: 'btn', onclick: closeModal }, 'Cancelar'), go2));
  call('jira:auth').then((a) => { hasAuth = a.hasToken; if (asked) { asked = ''; lookup(); } }).catch(() => {});
  input.focus();
}

function finishDialog(repo, s, targets) {
  const title = h('input', { type: 'text', value: `${s.flow.key} ${s.flow.slug.replace(/-/g, ' ')}`.trim() });
  const draft = h('input', { type: 'checkbox' });
  const out = h('div');
  const btn = h('button', { class: 'btn primary', 'data-busy': 'Abrindo PR...', onclick: (e) => busy(e.currentTarget, async () => {
    const r = await call('flow:finish', { dir: repo.dir, title: title.value, draft: draft.checked });
    out.textContent = '';
    out.append(h('ul', { class: 'steps' }, r.results.map((x) => h('li', null, x.error ? h('span', { class: 'err' }, `${x.base}: ${x.error}`)
      : h('span', null, `${x.existed ? 'Já existia' : 'Aberto'}: `, ext(x.url, `#${x.number} → ${x.base}`))))));
    btn.hidden = true;
    render();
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

// ---------- settings ----------

async function renderSettings() {
  const c = state.cfg || await call('config:get');
  main.append(h('h1', null, 'Configurações'), h('div', { class: 'sub' }, 'Ficam só neste computador.'));

  const ghBox = h('div', { class: 'card' }, h('strong', null, 'GitHub desta máquina'), h('div', { class: 'hint' }, h('span', { class: 'spin' }), ' Verificando git e gh...'));
  main.append(ghBox);
  call('github:check').then((g) => {
    state.gh = g;
    ghBox.lastChild.remove();
    const line = (ok, text) => h('div', null, h('span', { class: ok ? 'ok' : 'bad' }, ok ? '✓ ' : '✗ '), text);
    ghBox.append(line(Boolean(g.git), g.git || 'Git não encontrado. Instale em https://git-scm.com'));
    ghBox.append(line(Boolean(g.gh), g.gh || 'GitHub CLI (gh) não encontrado. Instale em https://cli.github.com'));
    if (g.gh) ghBox.append(line(g.loggedIn, g.loggedIn ? `Logado como @${g.login}` : 'gh sem login'));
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
    h('div', { class: 'hint' }, 'O DevFlow mostra os repositórios Git que estão nessas pastas (ou a própria pasta, se for um repositório).'), list, h('div', { style: 'margin-top:8px' }, add)));

  const mainB = h('input', { type: 'text', value: c.main });
  const devB = h('input', { type: 'text', value: c.develop });
  const remote = h('input', { type: 'text', value: c.remote });
  const every = h('input', { type: 'text', value: String(c.checkEveryMin), style: 'width:80px' });
  const notify = h('input', { type: 'checkbox', checked: c.notify });
  main.append(h('div', { class: 'card' }, h('strong', null, 'Fluxo e avisos'),
    h('div', { class: 'form', style: 'margin-top:10px' },
      h('label', null, 'Branch de produção'), mainB, h('label', null, 'Branch de integração'), devB, h('label', null, 'Remoto'), remote,
      h('label', null, 'Verificar PRs a cada'), h('div', { class: 'row' }, every, ' minutos'),
      h('label', null, ''), h('label', { class: 'row' }, notify, 'Notificar quando chegar PR para eu revisar'))));
  const jira = h('input', { type: 'text', value: c.jiraUrl, placeholder: 'https://suaempresa.atlassian.net' });
  const jiraEmail = h('input', { type: 'text', placeholder: 'seu e-mail do Jira' });
  const jiraToken = h('input', { type: 'password', placeholder: 'cole o token de API' });
  const jiraField = h('input', { type: 'text', value: c.jiraBranchField || 'customfield_10436' });
  const jiraState = h('div', { class: 'hint' });
  call('jira:auth').then((a) => {
    jiraEmail.value = a.email;
    if (a.hasToken) jiraToken.placeholder = 'token salvo (deixe vazio para manter)';
    if (!a.canEncrypt) jiraState.textContent = 'Este sistema não tem cofre de senhas: o token não pode ser salvo.';
  }).catch(() => {});
  const saveJira = () => call('jira:setAuth', { email: jiraEmail.value, token: jiraToken.value });
  main.append(h('div', { class: 'card' }, h('strong', null, 'Jira'),
    h('div', { class: 'hint' }, 'Ao digitar o id da issue em Iniciar, o DevFlow lê o campo Branch da issue. Use o seu login do Jira: o token é criado em ',
      ext('https://id.atlassian.com/manage-profile/security/api-tokens', 'id.atlassian.com → Tokens de API'), ' e fica guardado criptografado neste computador.'),
    h('div', { class: 'form', style: 'margin-top:10px' },
      h('label', null, 'Endereço'), jira, h('label', null, 'E-mail'), jiraEmail, h('label', null, 'Token de API'), jiraToken,
      h('label', null, 'Campo Branch'), jiraField),
    h('div', { class: 'row', style: 'margin-top:10px' },
      h('button', { class: 'btn', 'data-busy': 'Testando...', onclick: (e) => busy(e.currentTarget, async () => {
        state.cfg = await call('config:set', { jiraUrl: jira.value.trim(), jiraBranchField: jiraField.value.trim() });
        await saveJira();
        jiraToken.value = '';
        const me = await call('jira:test');
        jiraState.textContent = `✓ Conectado como ${me.name || me.email}.`;
      }) }, 'Testar conexão'), jiraState)));

  main.append(h('div', { class: 'row', style: 'margin-top:16px' }, h('span', { class: 'spacer' }),
    h('button', { class: 'btn primary', onclick: (e) => busy(e.currentTarget, async () => {
      state.cfg = await call('config:set', { folders, main: mainB.value.trim(), develop: devB.value.trim(), remote: remote.value.trim(), jiraUrl: jira.value.trim(), jiraBranchField: jiraField.value.trim(), checkEveryMin: Number(every.value), notify: notify.checked });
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
  updateBadge();
  call('github:check').then((g) => { state.gh = g; $('who').textContent = g.loggedIn ? `@${g.login}` : 'GitHub sem login'; if (!g.loggedIn) go('settings'); });
  await loadRepos();
  go(state.cfg.folders && state.cfg.folders.length ? 'review' : 'settings');
})();
