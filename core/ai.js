'use strict';
// "Sugerir com IA": runs the AI command the dev set up (claude -p, a Copilot CLI, ollama run <model>...),
// with no shell and no key kept by DevFlow. The prompt goes through stdin; the answer must be JSON.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { git } = require('./run');
const { COMMIT_TYPES, parseBranch } = require('./flow');

const MAX_DIFF = 60000;
const TIMEOUT_MS = 90000;
const running = new Map();

// Splits "prog arg 'two words'" into program and arguments (quotes "..." or '...').
function parseCommand(line) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(line || '')))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

// Finds the program on PATH (on Windows also .exe/.cmd/.bat), as a shell would.
function resolveProgram(prog, env = process.env) {
  const win = process.platform === 'win32';
  const exts = win ? (env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').map((e) => e.toLowerCase()) : [''];
  const has = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
  const tryAll = (base) => {
    if (path.extname(base) && has(base)) return base;
    for (const e of exts) if (has(base + e)) return base + e;
    return has(base) ? base : null;
  };
  if (/[\\/]/.test(prog)) return tryAll(path.resolve(prog));
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)) {
    const hit = tryAll(path.join(dir, prog));
    if (hit) return hit;
  }
  return null;
}

// Windows .cmd/.bat (npm shims such as claude.cmd) only run through cmd.exe: quote every argument and refuse
// the characters cmd would read as commands.
function spawnArgs(file, args) {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
    if ([file, ...args].some((a) => /[&|<>^%!"\r\n]/.test(a))) throw new Error('O comando de IA tem caracteres que o Windows não aceita aqui (& | < > ^ % ! ").');
    return { cmd: process.env.ComSpec || 'cmd.exe', list: ['/d', '/s', '/c', `"${[file, ...args].map((a) => `"${a}"`).join(' ')}"`], verbatim: true };
  }
  return { cmd: file, list: args, verbatim: false };
}

async function diffOf(dir, files) {
  const tracked = [];
  const untracked = [];
  for (const f of files) {
    const r = await git(dir, ['ls-files', '--error-unmatch', '--', f]);
    (r.ok ? tracked : untracked).push(f);
  }
  let text = '';
  if (tracked.length) {
    const r = await git(dir, ['diff', 'HEAD', '--no-color', '--', ...tracked]);
    text += r.stdout;
  }
  for (const f of untracked) {
    let content = '';
    try { content = fs.readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
    if (content.includes('\u0000')) { text += `\n--- arquivo novo (binário): ${f}\n`; continue; }
    text += `\n--- arquivo novo: ${f}\n${content.split(/\r?\n/).map((l) => `+${l}`).join('\n')}\n`;
  }
  const cut = text.length > MAX_DIFF;
  return { diff: cut ? text.slice(0, MAX_DIFF) : text, cut, size: text.length };
}

function prompt({ diff, cut, branch, files }) {
  const p = parseBranch(branch || '');
  return [
    'Você escreve mensagens de commit para um time brasileiro. Leia o diff e responda SOMENTE com um JSON, sem texto antes ou depois e sem bloco de código:',
    '{"type": "...", "scope": "...", "description": "...", "body": "..."}',
    '',
    'Regras (Conventional Commits):',
    `- type: um destes: ${COMMIT_TYPES.join(', ')}. feat = funcionalidade nova; fix = correção de erro.`,
    '- scope: opcional, uma palavra curta em minúsculas com a área (ex.: bolao, saque, partner). Use "" se não houver.',
    '- description: em português do Brasil, curta (até 72 caracteres), verbo no infinitivo, sem ponto final. Ex.: "desativar saque em múltiplos partners".',
    '- body: opcional, em português, explicando o que mudou e por quê, em até 3 linhas. Use "" se não precisar.',
    '- Não invente nada que não esteja no diff. Não inclua o id da issue: o DevFlow já adiciona "Refs:".',
    '',
    p ? `Issue: ${p.key}. Branch: ${branch} (tipo ${p.kind}).` : `Branch: ${branch || '(sem branch)'}.`,
    `Arquivos: ${files.join(', ')}`,
    cut ? `Atenção: o diff foi cortado nos primeiros ${MAX_DIFF} caracteres.` : '',
    '',
    'Diff:',
    diff || '(vazio)',
  ].filter((l) => l !== null).join('\n');
}

// Takes the JSON out of the answer (some tools wrap it in ``` or add text) and checks it.
function parseAnswer(text) {
  const s = String(text || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('A IA não respondeu no formato esperado (JSON). Tente de novo.');
  let j;
  try { j = JSON.parse(s.slice(a, b + 1)); } catch { throw new Error('A IA não respondeu no formato esperado (JSON). Tente de novo.'); }
  const type = String(j.type || '').trim().toLowerCase();
  const description = String(j.description || '').trim().replace(/\s+/g, ' ').replace(/\.$/, '');
  if (!COMMIT_TYPES.includes(type)) throw new Error(`A IA sugeriu um tipo que não existe ("${type}"). Tente de novo.`);
  if (!description) throw new Error('A IA não sugeriu a descrição. Tente de novo.');
  return { type, scope: String(j.scope || '').trim().toLowerCase().slice(0, 40), description: description.slice(0, 120), body: String(j.body || '').trim().slice(0, 2000) };
}

function runCommand(id, line, input, cwd, timeoutMs = TIMEOUT_MS) {
  const [prog, ...args] = parseCommand(line);
  if (!prog) return Promise.reject(new Error('Configure o comando de IA em Configurações.'));
  const file = resolveProgram(prog);
  if (!file) return Promise.reject(new Error(`Não encontrei "${prog}" neste computador. Confira o comando de IA em Configurações.`));
  const { cmd, list, verbatim } = spawnArgs(file, args);
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, list, { cwd, windowsHide: true, windowsVerbatimArguments: verbatim, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let end = null;
    const finish = (fn) => { if (end) return; end = fn; clearTimeout(timer); running.delete(id); fn(); };
    const stop = (msg) => finish(() => { try { child.kill(); } catch { /* gone */ } reject(new Error(msg)); });
    const timer = setTimeout(() => stop(`A IA não respondeu em ${Math.round(timeoutMs / 1000)} segundos. Tente de novo.`), timeoutMs);
    running.set(id, () => stop('Cancelado.'));
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => finish(() => reject(new Error(`Não deu para rodar o comando de IA: ${e.message}`))));
    child.on('close', (code) => finish(() => (code === 0 ? resolve(out)
      : reject(new Error(`O comando de IA falhou (código ${code}). ${err.trim().split(/\r?\n/).slice(-3).join(' ')}`.trim())))));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function suggest(dir, { command, files, branch, id = 'ai', timeoutMs } = {}) {
  if (!Array.isArray(files) || !files.length) throw new Error('Marque os arquivos para a IA ler.');
  const d = await diffOf(dir, files);
  const out = await runCommand(id, command, prompt({ ...d, branch, files }), dir, timeoutMs);
  return { ...parseAnswer(out), cut: d.cut, size: d.size };
}

function cancel(id = 'ai') { const fn = running.get(id); if (fn) fn(); return Boolean(fn); }

module.exports = { suggest, cancel, parseCommand, parseAnswer, prompt, resolveProgram, MAX_DIFF };
