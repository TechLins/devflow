'use strict';
// Git flow adapted to the team's process: "finish" opens pull requests instead of merging.
// Merges stay with the PO on GitHub.
//
//   feature/KEY-123-descricao   História e Tarefa   main    -> PR to develop
//   fix/KEY-123-descricao       Bug                 develop -> PR to develop
//   hotfix/KEY-123-descricao    bug crítico         main    -> PR to main

const { git, gh, ghJson, why } = require('./run');

const KINDS = {
  feature: { prefix: 'feature', label: 'Feature', base: (c) => c.main, targets: (c) => [c.develop] },
  fix: { prefix: 'fix', label: 'Fix', base: (c) => c.develop, targets: (c) => [c.develop] },
  hotfix: { prefix: 'hotfix', label: 'Hotfix', base: (c) => c.main, targets: (c) => [c.main] },
};

const KEY = /^[A-Z][A-Z0-9]+-\d+$/;

function defaults(cfg = {}) {
  return { main: cfg.main || 'main', develop: cfg.develop || 'develop', remote: cfg.remote || 'origin', jiraUrl: cfg.jiraUrl || '', org: cfg.org || '' };
}

// The app is the company's: it only works with repositories of its GitHub organization (cfg.org).
function inOrg(full, cfg) {
  const org = defaults(cfg).org;
  return !org || String(full || '').split('/')[0].toLowerCase() === org.toLowerCase();
}

// "Ajuste no Bolão!" -> "ajuste-no-bolao"
function slugify(text) {
  return String(text || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/g, '');
}

function branchName(kind, key, description) {
  if (!KINDS[kind]) throw new Error(`Tipo desconhecido: ${kind}`);
  const k = String(key || '').trim().toUpperCase();
  if (!KEY.test(k)) throw new Error('Informe o id do Jira, por exemplo DJB-123.');
  const slug = slugify(description);
  if (!slug) throw new Error('Informe uma descrição curta, de 3 ou 4 palavras.');
  return `${KINDS[kind].prefix}/${k}-${slug}`;
}

// "feature/DJB-123-ajuste-no-bolao" -> { kind: 'feature', key: 'DJB-123', slug: 'ajuste-no-bolao' }
function parseBranch(name) {
  const m = /^(feature|fix|hotfix)\/([A-Za-z][A-Za-z0-9]+-\d+)(?:-(.+))?$/.exec(String(name || '').trim());
  if (!m) return null;
  return { kind: m[1], key: m[2].toUpperCase(), slug: m[3] || '' };
}

// Accepts what the dev pastes: "DJB-123", "DJB-123 ajuste no bolão" or the Branch field "feature/DJB-123-ajuste-no-bolao".
function readInput(kind, keyOrBranch, description) {
  const parsed = parseBranch(keyOrBranch);
  if (parsed) {
    if (parsed.kind !== kind) throw new Error(`Esse nome é de ${KINDS[parsed.kind].label}, não de ${KINDS[kind].label}.`);
    return { branch: `${parsed.kind}/${parsed.key}${parsed.slug ? '-' + parsed.slug : ''}`, key: parsed.key };
  }
  const m = /^\s*([A-Za-z][A-Za-z0-9]+-\d+)\s*(.*)$/.exec(String(keyOrBranch || ''));
  const key = m ? m[1].toUpperCase() : '';
  const desc = description || (m ? m[2] : '');
  return { branch: branchName(kind, key, desc), key };
}

// ---------- reading the repository ----------

async function status(dir) {
  const r = await git(dir, ['status', '--porcelain=v2', '--branch', '--untracked-files=all']);
  if (!r.ok) throw new Error(why(r, 'Não deu para ler o repositório'));
  const out = { branch: '', upstream: '', ahead: 0, behind: 0, files: [] };
  for (const line of r.stdout.split(/\r?\n/)) {
    if (line.startsWith('# branch.head ')) out.branch = line.slice(14);
    else if (line.startsWith('# branch.upstream ')) out.upstream = line.slice(18);
    else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) { out.ahead = Number(m[1]); out.behind = Number(m[2]); }
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const parts = line.split(' ');
      const xy = parts[1];
      const file = line.startsWith('2 ') ? line.split('\t')[0].split(' ').slice(9).join(' ') : parts.slice(8).join(' ');
      out.files.push({ path: file, state: xy.replace(/\./g, '').charAt(0) || 'M' });
    } else if (line.startsWith('u ')) {
      out.files.push({ path: line.split(' ').slice(10).join(' '), state: 'U' });
    } else if (line.startsWith('? ')) {
      out.files.push({ path: line.slice(2), state: '?' });
    }
  }
  if (out.branch === '(detached)') out.branch = '';
  out.flow = parseBranch(out.branch);
  return out;
}

async function localBranches(dir) {
  const r = await git(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
  return r.ok ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
}

async function exists(dir, ref) {
  return (await git(dir, ['rev-parse', '--verify', '--quiet', ref])).ok;
}

async function fetch(dir, cfg) {
  const c = defaults(cfg);
  const r = await git(dir, ['fetch', c.remote, '--prune']);
  if (!r.ok) throw new Error(why(r, 'Não deu para buscar as novidades do GitHub'));
}

// ---------- the flow ----------

async function requireClean(dir, action) {
  const s = await status(dir);
  if (s.files.length) {
    throw new Error(`Há ${s.files.length} arquivo(s) alterado(s) em ${s.branch || 'HEAD'}. Faça o commit ou descarte antes de ${action}.`);
  }
  return s;
}

// Starts feature/ and hotfix/ from the remote main, fix/ from the remote develop, and publishes it.
async function start(dir, kind, keyOrBranch, description, cfg, opts = {}) {
  const c = defaults(cfg);
  const { branch } = readInput(kind, keyOrBranch, description);
  if (c.org && !inOrg(await remoteFull(dir, c), c)) throw new Error(`O DevFlow só trabalha com repositórios da ${c.org}.`);
  await requireClean(dir, `iniciar ${branch}`);
  await fetch(dir, c);
  const steps = [];
  if (await exists(dir, `refs/heads/${branch}`)) {
    const r = await git(dir, ['switch', branch]);
    if (!r.ok) throw new Error(why(r));
    steps.push(`A branch ${branch} já existia: troquei para ela.`);
    return { branch, steps, existed: true };
  }
  if (await exists(dir, `refs/remotes/${c.remote}/${branch}`)) {
    const r = await git(dir, ['switch', '--track', '-c', branch, `${c.remote}/${branch}`]);
    if (!r.ok) throw new Error(why(r));
    steps.push(`A branch ${branch} já existia no GitHub: baixei e troquei para ela.`);
    return { branch, steps, existed: true };
  }
  const base = KINDS[kind].base(c);
  if (!(await exists(dir, `refs/remotes/${c.remote}/${base}`))) throw new Error(`Não encontrei ${c.remote}/${base} neste repositório.`);
  const r = await git(dir, ['switch', '--no-track', '-c', branch, `${c.remote}/${base}`]);
  if (!r.ok) throw new Error(why(r));
  steps.push(`Criei ${branch} a partir de ${c.remote}/${base}.`);
  if (opts.publish !== false) {
    const p = await git(dir, ['push', '-u', c.remote, branch]);
    if (!p.ok) throw new Error(`Branch criada, mas o envio ao GitHub falhou: ${why(p)}`);
    steps.push('Publiquei a branch no GitHub.');
  }
  return { branch, steps, existed: false };
}

const COMMIT_TYPES = ['feat', 'fix', 'refactor', 'style', 'test', 'docs', 'chore', 'perf', 'build', 'ci'];

// Conventional Commits in Portuguese with "Refs: KEY" in the body (team rule).
function commitMessage({ type, scope, message, body, key }) {
  if (!COMMIT_TYPES.includes(type)) throw new Error('Escolha o tipo do commit.');
  const msg = String(message || '').trim().replace(/\s+/g, ' ');
  if (!msg) throw new Error('Escreva a descrição do commit.');
  const sc = slugify(scope);
  const lines = [`${type}${sc ? `(${sc})` : ''}: ${msg}`];
  const extra = String(body || '').trim();
  if (extra) lines.push('', extra);
  if (key) lines.push('', `Refs: ${key}`);
  return lines.join('\n');
}

async function commit(dir, fields, files) {
  const s = await status(dir);
  if (!s.files.length) throw new Error('Não há alterações para o commit.');
  const key = fields.key || (s.flow && s.flow.key) || '';
  const message = commitMessage({ ...fields, key });
  const list = Array.isArray(files) && files.length ? files : null;
  const add = await git(dir, list ? ['add', '--', ...list] : ['add', '-A']);
  if (!add.ok) throw new Error(why(add));
  const r = await git(dir, ['commit', '-m', message]);
  if (!r.ok) throw new Error(why(r, 'O commit falhou'));
  return { message };
}

async function push(dir, cfg, branchName) {
  const c = defaults(cfg);
  const branch = branchName || (await status(dir)).branch;
  if (!branch) throw new Error('Nenhuma branch ativa.');
  if (branch === c.main || branch === c.develop) throw new Error(`Não envio direto para ${branch}: o processo pede PR.`);
  const r = await git(dir, ['push', '-u', c.remote, branch]);
  if (!r.ok) throw new Error(why(r, 'O envio falhou'));
  return { branch };
}

// The branch a flow branch comes from: develop for fix/, main for feature/ and hotfix/.
function baseOf(branch, cfg) {
  const c = defaults(cfg);
  const info = parseBranch(branch);
  return info ? KINDS[info.kind].base(c) : c.main;
}

// Brings the base branch into the current one ("atualizar com a main/develop"). Stops on conflict.
async function updateFromBase(dir, cfg) {
  const c = defaults(cfg);
  const s = await requireClean(dir, 'atualizar a branch');
  const base = baseOf(s.branch, c);
  await fetch(dir, c);
  const r = await git(dir, ['merge', '--no-edit', `${c.remote}/${base}`]);
  if (!r.ok) {
    await git(dir, ['merge', '--abort']);
    throw new Error(`Conflito ao trazer a ${base}. Nada foi alterado; resolva o conflito no seu editor (git merge ${c.remote}/${base}).`);
  }
  return { note: `Branch atualizada com a ${base}. Lembre: branch que muda depois do teste volta para Em Teste.` };
}

async function remoteFull(dir, cfg) {
  const c = defaults(cfg);
  const r = await git(dir, ['config', '--get', `remote.${c.remote}.url`]);
  const m = r.ok ? /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(r.stdout.trim()) : null;
  return m ? `${m[1]}/${m[2]}` : '';
}

async function prsFor(dir, branch, cfg) {
  const full = await remoteFull(dir, cfg);
  if (!full) return [];
  const list = await ghJson(['pr', 'list', '-R', full, '--head', branch, '--state', 'all', '--json', 'number,url,state,baseRefName,isDraft,reviewDecision,title'], dir);
  return Array.isArray(list) ? list : [];
}

// The repository's own pull request template, when it has one (GitHub's usual places).
function prTemplate(dir) {
  const fs = require('fs');
  const path = require('path');
  for (const rel of ['.github/pull_request_template.md', '.github/PULL_REQUEST_TEMPLATE.md', 'pull_request_template.md', 'PULL_REQUEST_TEMPLATE.md', 'docs/pull_request_template.md']) {
    try { const t = fs.readFileSync(path.join(dir, rel), 'utf8').trim(); if (t) return t; } catch { /* next */ }
  }
  return '';
}

function prBody(info, base, c, template) {
  const jira = c.jiraUrl ? `${c.jiraUrl.replace(/\/+$/, '')}/browse/${info.key}` : '';
  const lines = [
    `Issue: ${jira ? `[${info.key}](${jira})` : info.key}`,
    '',
    `Branch \`${info.branch}\` → \`${base}\`. Aberto pelo DevFlow, sem merge: o merge é do PO.`,
    '',
    '- [ ] Notas para o QA e Notas de deploy comentadas na issue do Jira',
    '- [ ] Aprovação do dev responsável do repositório (code review)',
    '- [ ] Aprovação do QA depois do teste da branch',
  ];
  if (template) lines.push('', '---', '', template);
  lines.push('', `Refs: ${info.key}`);
  return lines.join('\n');
}

// "Finalizar": pushes and opens the PRs the process asks for. Never merges.
// opts.branch finishes another local branch than the current one (used by the Branches view).
async function finish(dir, cfg, opts = {}) {
  const c = defaults(cfg);
  const s = await status(dir);
  const branch = opts.branch || s.branch;
  const info = parseBranch(branch);
  if (!info) throw new Error(`${branch || 'A branch atual'} não é feature/, fix/ nem hotfix/ com o id do Jira.`);
  if (branch === s.branch && s.files.length) throw new Error(`Há ${s.files.length} arquivo(s) sem commit. Faça o commit antes de finalizar.`);
  if (!(await exists(dir, `refs/heads/${branch}`))) throw new Error(`A branch ${branch} não existe neste repositório.`);
  const full = await remoteFull(dir, c);
  if (!full) throw new Error('O remoto não é um repositório do GitHub.');
  if (!inOrg(full, c)) throw new Error(`O DevFlow só abre PR em repositórios da ${c.org}.`);
  const p = await git(dir, ['push', '-u', c.remote, branch]);
  if (!p.ok) throw new Error(`O envio falhou: ${why(p)}`);

  const title = (opts.title || '').trim() || `${info.key} ${info.slug.replace(/-/g, ' ')}`.trim();
  const existing = await prsFor(dir, branch, c);
  const results = [];
  for (const base of KINDS[info.kind].targets(c)) {
    const open = existing.find((x) => x.baseRefName === base && x.state === 'OPEN');
    if (open) { results.push({ base, url: open.url, number: open.number, existed: true }); continue; }
    const r = await gh(['pr', 'create', '-R', full, '--base', base, '--head', branch,
      '--title', info.kind === 'hotfix' ? `Hotfix ${title}` : title,
      '--body', prBody({ ...info, branch }, base, c, prTemplate(dir)), ...(opts.draft ? ['--draft'] : [])], dir);
    if (!r.ok) { results.push({ base, error: why(r, 'Não deu para abrir o PR') }); continue; }
    const url = (r.stdout.match(/https:\/\/\S+\/pull\/\d+/) || [''])[0];
    results.push({ base, url, number: Number((url.match(/(\d+)$/) || [])[1]) || null, existed: false });
  }
  return { branch, results };
}

// "Fechar": when every PR of the branch is merged (or closed), go back to main and delete the local branch.
async function close(dir, branch, cfg) {
  const c = defaults(cfg);
  const info = parseBranch(branch);
  if (!info) throw new Error('Só fecho branches feature/, fix/ ou hotfix/.');
  const prs = await prsFor(dir, branch, c);
  const needed = KINDS[info.kind].targets(c);
  const pending = needed.filter((base) => !prs.some((x) => x.baseRefName === base && x.state === 'MERGED'));
  if (pending.length) throw new Error(`Ainda falta o merge do PR para: ${pending.join(', ')}. A branch fica até o PO fazer o merge.`);
  const s = await status(dir);
  if (s.branch === branch) {
    if (s.files.length) throw new Error('Há alterações sem commit nesta branch.');
    await fetch(dir, c);
    const sw = await git(dir, ['switch', c.main]);
    if (!sw.ok) {
      const t = await git(dir, ['switch', '--track', '-c', c.main, `${c.remote}/${c.main}`]);
      if (!t.ok) throw new Error(why(t));
    }
    await git(dir, ['merge', '--ff-only', `${c.remote}/${c.main}`]);
  }
  const d = await git(dir, ['branch', '-D', branch]);
  if (!d.ok) throw new Error(why(d));
  return { note: `Branch ${branch} apagada deste computador. Os PRs já tinham merge.` };
}

// "Baixar": brings the GitHub commits of the current branch (only fast-forward, never a hidden merge).
async function pull(dir, cfg) {
  const c = defaults(cfg);
  await requireClean(dir, 'baixar');
  const s = await status(dir);
  if (!s.upstream) throw new Error('Esta branch ainda não está no GitHub. Use "Enviar commits".');
  const r = await git(dir, ['pull', '--ff-only', c.remote, s.branch]);
  if (!r.ok) throw new Error(`Não deu para baixar sem merge: ${why(r)}`);
  return { branch: s.branch };
}

async function switchTo(dir, branch) {
  await requireClean(dir, `trocar para ${branch}`);
  const r = await git(dir, ['switch', branch]);
  if (!r.ok) throw new Error(why(r));
}

// Every flow branch of this repository, here and on GitHub (as of the last fetch).
async function flowBranches(dir, cfg) {
  const c = defaults(cfg);
  const r = await git(dir, ['for-each-ref', '--format=%(refname)', 'refs/heads', `refs/remotes/${c.remote}`]);
  if (!r.ok) return [];
  const names = new Set();
  for (const ref of r.stdout.split(/\r?\n/).filter(Boolean)) {
    const name = ref.startsWith('refs/heads/') ? ref.slice(11) : ref.slice(`refs/remotes/${c.remote}/`.length);
    if (parseBranch(name)) names.add(name);
  }
  return [...names];
}

// The flow branches of a Jira id in this repository, here and on GitHub (as of the last fetch).
async function findByKey(dir, key, cfg) {
  const k = String(key || '').trim().toUpperCase();
  if (!KEY.test(k)) return [];
  return (await flowBranches(dir, cfg)).filter((b) => parseBranch(b).key === k);
}

// Where one branch stands in one repository: here, on GitHub, current, commits to send or to bring.
async function branchState(dir, branch, cfg) {
  const c = defaults(cfg);
  const s = await status(dir);
  const local = await exists(dir, `refs/heads/${branch}`);
  const remote = await exists(dir, `refs/remotes/${c.remote}/${branch}`);
  const out = { local, remote, current: s.branch === branch, files: s.branch === branch ? s.files.length : 0, dirty: s.files.length, currentBranch: s.branch, ahead: 0, behind: 0 };
  if (local && remote) {
    const r = await git(dir, ['rev-list', '--left-right', '--count', `refs/heads/${branch}...refs/remotes/${c.remote}/${branch}`]);
    const m = r.ok ? /(\d+)\s+(\d+)/.exec(r.stdout) : null;
    if (m) { out.ahead = Number(m[1]); out.behind = Number(m[2]); }
  } else if (local) {
    const r = await git(dir, ['rev-list', '--count', `refs/remotes/${c.remote}/${baseOf(branch, c)}..refs/heads/${branch}`]);
    if (r.ok) out.ahead = Number(r.stdout.trim()) || 0;
  }
  return out;
}

async function discard(dir, files) {
  const list = Array.isArray(files) ? files : [];
  if (!list.length) throw new Error('Escolha os arquivos.');
  await git(dir, ['restore', '--staged', '--worktree', '--', ...list]);
  await git(dir, ['clean', '-f', '--', ...list]);
}

module.exports = {
  KINDS, COMMIT_TYPES, defaults, inOrg, slugify, branchName, parseBranch, readInput,
  status, localBranches, exists, fetch, start, commit, commitMessage, push, baseOf, updateFromBase,
  remoteFull, prsFor, prTemplate, finish, close, pull, switchTo, discard, flowBranches, findByKey, branchState,
};
