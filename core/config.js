'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS = { folders: [], main: 'main', develop: 'develop', remote: 'origin', jiraUrl: 'https://bichoplay.atlassian.net', jiraBranchField: 'customfield_10436', checkEveryMin: 3, notify: true, aiCommand: '' };

function file(dir) { return path.join(dir, 'config.json'); }

function read(dir) {
  try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file(dir), 'utf8')) }; } catch { return { ...DEFAULTS }; }
}

function write(dir, patch) {
  const cfg = { ...read(dir), ...patch };
  cfg.folders = [...new Set((cfg.folders || []).map(String).filter(Boolean))];
  cfg.checkEveryMin = Math.min(60, Math.max(1, Number(cfg.checkEveryMin) || 3));
  if (cfg.jiraUrl && !/^https:\/\//i.test(cfg.jiraUrl)) throw new Error('O endereço do Jira precisa começar com https://');
  cfg.jiraBranchField = String(cfg.jiraBranchField || '').trim() || DEFAULTS.jiraBranchField;
  if (!/^customfield_\d+$/.test(cfg.jiraBranchField)) throw new Error('Campo Branch do Jira inválido, ex.: customfield_10436.');
  cfg.aiCommand = String(cfg.aiCommand || '').trim();
  if (cfg.aiCommand.length > 300 || /[\r\n]/.test(cfg.aiCommand)) throw new Error('Comando de IA inválido: use uma linha só.');
  for (const k of ['main', 'develop', 'remote']) {
    if (!/^[A-Za-z0-9._/-]+$/.test(cfg[k] || '')) throw new Error(`Nome inválido em ${k}.`);
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file(dir), JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  return cfg;
}

module.exports = { read, write, DEFAULTS };
