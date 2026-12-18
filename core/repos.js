'use strict';
// Finds the Git repositories in a folder (the folder itself, or its direct subfolders).

const fs = require('fs');
const path = require('path');
const { git, pool } = require('./run');
const flow = require('./flow');

function expandHome(p) {
  const home = require('os').homedir();
  if (!p) return p;
  if (p === '~') return home;
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(home, p.slice(2));
  return p;
}

async function scan(folders, cfg) {
  const dirs = [];
  for (const raw of folders || []) {
    const base = path.resolve(expandHome(raw));
    if (!fs.existsSync(base)) continue;
    if (fs.existsSync(path.join(base, '.git'))) { dirs.push(base); continue; }
    for (const d of fs.readdirSync(base, { withFileTypes: true })) {
      if (d.isDirectory() && fs.existsSync(path.join(base, d.name, '.git'))) dirs.push(path.join(base, d.name));
    }
  }
  const unique = [...new Set(dirs)];
  const list = await pool(unique, 8, async (dir) => {
    const [s, full] = await Promise.all([flow.status(dir).catch((e) => ({ error: e.message })), flow.remoteFull(dir, cfg)]);
    return { dir, name: path.basename(dir), full, ...s };
  });
  // Only the company's repositories (cfg.org); the others are not shown.
  return list.filter((r) => r.full && flow.inOrg(r.full, cfg)).sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = { scan, expandHome };
