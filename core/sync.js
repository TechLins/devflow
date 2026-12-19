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

// Commits of origin/main not in origin/develop, and the hotfix/ and release/ branches merged in them.
async function pending(dir, cfg, { fetch = true } = {}) {
  const c = flow.defaults(cfg);
  if (fetch) await flow.fetch(dir, cfg);
  const range = `refs/remotes/${c.remote}/${c.develop}..refs/remotes/${c.remote}/${c.main}`;
  const n = await git(dir, ['rev-list', '--count', range]);
  if (!n.ok) throw new Error(why(n, `Não achei ${c.remote}/${c.main} ou ${c.remote}/${c.develop}`));
  const ahead = Number(n.stdout.trim()) || 0;
  const log = ahead ? await git(dir, ['log', '--merges', '--format=%s', range]) : { stdout: '' };
  const items = [...new Set(log.stdout.split(/\r?\n/).map((s) => (/((?:hotfix|release)\/[^\s'"]+)/i.exec(s) || [])[1]).filter(Boolean))];
  return { ahead, items, fromHotfixOrRelease: items.length > 0 };
}

async function conflictedFiles(wt) {
  const r = await git(wt, ['diff', '--name-only', '--diff-filter=U']);
  return r.stdout.split(/\r?\n/).filter(Boolean);
}

// The merge itself: worktree on origin/develop, merge --no-ff origin/main, push to develop, remove the worktree.
async function mergeMainIntoDevelop(dir, cfg) {
  const c = flow.defaults(cfg);
  const p = await pending(dir, cfg);
  if (!p.ahead) return { merged: false, note: `A ${c.develop} já tem tudo da ${c.main}.` };
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-sync-'));
  fs.rmdirSync(wt);
  const add = await git(dir, ['worktree', 'add', '--detach', wt, `refs/remotes/${c.remote}/${c.develop}`]);
  if (!add.ok) throw new Error(why(add, 'Não deu para preparar a cópia temporária da develop'));
  try {
    const what = p.items.length ? p.items.join(', ') : `${p.ahead} commit(s)`;
    const msg = `chore: merge da ${c.main} na ${c.develop} (${what})`;
    const m = await git(wt, ['merge', '--no-ff', '--no-edit', '-m', msg, `refs/remotes/${c.remote}/${c.main}`]);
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
    return { merged: true, items: p.items, ahead: p.ahead, note: `Merge da ${c.main} na ${c.develop} enviado (${what}).` };
  } finally {
    await git(dir, ['worktree', 'remove', '--force', wt]);
    await git(dir, ['worktree', 'prune']);
  }
}

module.exports = { canSync, pending, mergeMainIntoDevelop };
