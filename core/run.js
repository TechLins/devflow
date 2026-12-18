'use strict';
// Runs git and gh (the GitHub CLI already logged in on the machine). Never throws: returns ok/stdout/stderr.

const { execFile } = require('child_process');

function exec(cmd, args, opts = {}) {
  // Tests replace gh with a Node script (DEVFLOW_GH_SCRIPT), so they never reach the real GitHub.
  if (cmd === 'gh' && process.env.DEVFLOW_GH_SCRIPT) {
    args = [process.env.DEVFLOW_GH_SCRIPT, ...args];
    cmd = process.env.DEVFLOW_NODE || process.execPath;
  }
  return new Promise((resolve) => {
    execFile(cmd, args, {
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      // git must never stop to ask for a password or open an editor: the app has no terminal.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GH_PROMPT_DISABLED: '1', ...(opts.env || {}) },
      cwd: opts.cwd,
    }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        missing: Boolean(err && err.code === 'ENOENT'),
        stdout: stdout ? String(stdout) : '',
        stderr: stderr ? String(stderr) : '',
      });
    });
  });
}

const git = (cwd, args) => exec('git', args, { cwd });
const gh = (args, cwd) => exec('gh', args, { cwd });

async function ghJson(args, cwd) {
  const r = await gh(args, cwd);
  if (!r.ok || !r.stdout.trim()) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

// The error text worth showing to a person (last meaningful lines of stderr).
function why(r, fallback) {
  const text = (r.stderr || r.stdout || '').trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ');
  return text || fallback || 'Erro desconhecido';
}

async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      try { out[i] = await fn(items[i], i); } catch (e) { out[i] = { error: e && e.message ? e.message : String(e) }; }
    }
  }));
  return out;
}

module.exports = { exec, git, gh, ghJson, why, pool };
