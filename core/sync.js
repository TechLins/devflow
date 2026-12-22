'use strict';
// Devops only: brings main into develop after a hotfix/ or release/ is merged into main, with a direct merge
// (no PR). Works in a temporary worktree, so the dev's current branch and changes are never touched.
const fs = require('fs');
const os = require('os');
const path = require('path');
const flow = require('./flow');
const { git, ghJson, exec, why } = require('./run');

// Who may do it: the devops team of Configurações when set, else admin or maintain on the repository.
async function canSync(full, cfg) {
  if (!full) return false;
  const login = (await exec('gh', ['api', 'user', '--jq', '.login'])).stdout.trim();
  if (!login) return false;
  if (cfg.devopsTeam) {
    const org = full.split('/')[0];
    const m = await ghJson(['api', `orgs/${org}/teams/${cfg.devopsTeam}/memberships/${login}`]);
    return Boolean(m && m.state === 'active');
  }
  const p = await ghJson(['api', `repos/${full}/collaborators/${login}/permission`]);
  const role = String((p && (p.role_name || p.permission)) || '').toLowerCase();
  return role === 'admin' || role === 'maintain';
}

// Commits of origin/main not in origin/develop, and the hotfix/ and release/ branches merged in them
// (oldest merge first, each with its merge commit), read from the merge commits of main.
async function pending(dir, cfg, { fetch = true } = {}) {
  const c = flow.defaults(cfg);
  if (fetch) await flow.fetch(dir, cfg);
  const range = `refs/remotes/${c.remote}/${c.develop}..refs/remotes/${c.remote}/${c.main}`;
  const n = await git(dir, ['rev-list', '--count', range]);
  if (!n.ok) throw new Error(why(n, `Não achei ${c.remote}/${c.main} ou ${c.remote}/${c.develop}`));
  const ahead = Number(n.stdout.trim()) || 0;
  const log = ahead ? await git(dir, ['log', '--merges', '--reverse', '--format=%H%x09%ct%x09%s', range]) : { stdout: '' };
  const byName = new Map();
  for (const line of log.stdout.split(/\r?\n/).filter(Boolean)) {
    const [sha, ct, subject] = line.split('\t');
    const m = /((?:hotfix|release)\/[^\s'"]+)/i.exec(subject || '');
    if (!m) continue;
    byName.delete(m[1]); // merged again later: keep the last merge, in its place
    byName.set(m[1], { branch: m[1], sha, at: new Date(Number(ct) * 1000).toISOString() });
  }
  const items = [...byName.values()].sort((a, b) => a.at.localeCompare(b.at));
  return { ahead, items, fromHotfixOrRelease: items.length > 0 };
}

async function conflictedFiles(wt) {
  const r = await git(wt, ['diff', '--name-only', '--diff-filter=U']);
  return r.stdout.split(/\r?\n/).filter(Boolean);
}

// The merge itself: worktree on origin/develop, merge --no-ff, push to develop, remove the worktree.
// With opts.sha (the merge commit of one hotfix/release in main) it brings main only up to that commit;
// the older hotfix/release still missing in develop come along (they are in its history).
async function mergeMainIntoDevelop(dir, cfg, opts = {}) {
  const c = flow.defaults(cfg);
  const p = await pending(dir, cfg);
  if (!p.ahead) return { merged: false, note: `A ${c.develop} já tem tudo da ${c.main}.` };
  let target = `refs/remotes/${c.remote}/${c.main}`;
  let carried = p.items;
  if (opts.sha) {
    const i = p.items.findIndex((x) => x.sha === opts.sha);
    if (i < 0) {
      const inDev = await git(dir, ['merge-base', '--is-ancestor', opts.sha, `refs/remotes/${c.remote}/${c.develop}`]);
      if (inDev.ok) return { merged: false, note: `${opts.branch || 'Esse merge'} já está na ${c.develop}.` };
      throw new Error('Não achei esse merge na main. Atualize o card.');
    }
    target = opts.sha;
    carried = p.items.slice(0, i + 1);
  }
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-sync-'));
  fs.rmdirSync(wt);
  const add = await git(dir, ['worktree', 'add', '--detach', wt, `refs/remotes/${c.remote}/${c.develop}`]);
  if (!add.ok) throw new Error(why(add, 'Não deu para preparar a cópia temporária da develop'));
  try {
    const names = carried.map((x) => x.branch);
    const what = names.length ? names.join(', ') : `${p.ahead} commit(s)`;
    const msg = opts.sha && opts.branch ? `chore: merge de ${opts.branch} da ${c.main} na ${c.develop}${names.length > 1 ? ` (junto: ${names.filter((n) => n !== opts.branch).join(', ')})` : ''}`
      : `chore: merge da ${c.main} na ${c.develop} (${what})`;
    const m = await git(wt, ['merge', '--no-ff', '--no-edit', '-m', msg, target]);
    if (!m.ok) {
      const files = await conflictedFiles(wt);
      await git(wt, ['merge', '--abort']);
      if (files.length) { const e = new Error(`Conflito: resolva manualmente (${files.join(', ')}). Nada foi enviado.`); e.conflict = files; throw e; }
      throw new Error(why(m, 'O merge falhou. Nada foi enviado'));
    }
    const push = await git(wt, ['push', c.remote, `HEAD:refs/heads/${c.develop}`]);
    if (!push.ok) {
      const text = `${push.stderr}\n${push.stdout}`;
      if (/protected|GH006|denied|not allowed|permission/i.test(text)) {
        throw new Error(`O GitHub recusou o envio direto para a ${c.develop}: a sua conta precisa poder passar pela proteção (bypass) da ${c.develop}. Mensagem: ${why(push, '')}`);
      }
      throw new Error(why(push, `Não deu para enviar para a ${c.develop}`));
    }
    // Keeps the local develop in step when it is not checked out (ignore when it is).
    await git(dir, ['fetch', c.remote, `${c.develop}:${c.develop}`]);
    return { merged: true, items: names, note: `Merge na ${c.develop} enviado (${what}).` };
  } finally {
    await git(dir, ['worktree', 'remove', '--force', wt]);
    await git(dir, ['worktree', 'prune']);
  }
}

// A pull request marked "levar para a develop quando tiver merge" (entry: { repo, number, branch }).
// Open: nothing to do. Closed without merge: drop the mark. Merged into main: brings that branch to
// develop in every repository (repos: [{ dir, name }]) where a branch with the same name entered main
// and is not in develop yet. One result per repository; a problem in one does not stop the others.
async function watchStep(entry, repos, cfg) {
  const pr = await ghJson(['pr', 'view', String(entry.number), '-R', entry.repo, '--json', 'state,headRefName,baseRefName']);
  if (!pr) throw new Error(`Não consegui ler o PR #${entry.number} de ${entry.repo}.`);
  if (pr.state === 'OPEN') return { state: 'open' };
  if (pr.state !== 'MERGED') return { state: 'closed' };
  const branch = entry.branch || pr.headRefName;
  const results = [];
  for (const r of repos) {
    let p;
    try { p = await pending(r.dir, cfg); } catch (e) { results.push({ name: r.name, dir: r.dir, ok: false, msg: e.message }); continue; }
    const it = p.items.find((x) => x.branch === branch);
    if (!it) continue;
    try {
      const res = await mergeMainIntoDevelop(r.dir, cfg, { sha: it.sha, branch });
      results.push({ name: r.name, dir: r.dir, ok: true, msg: res.note });
    } catch (e) { results.push({ name: r.name, dir: r.dir, ok: false, msg: e.message }); }
  }
  return { state: 'merged', branch, results };
}

module.exports = { canSync, pending, mergeMainIntoDevelop, watchStep };
