'use strict';
// The dev's Jira e-mail and API token, kept encrypted by the system (Electron safeStorage:
// DPAPI on Windows, Keychain on Mac, the keyring on Linux). Never written in config.json.
const fs = require('fs');
const path = require('path');

function create(dir, crypto) {
  const file = () => path.join(dir(), 'jira-auth.bin');
  async function read() {
    try {
      const raw = fs.readFileSync(file());
      const { result } = await crypto.decryptStringAsync(raw);
      const data = JSON.parse(result);
      return data && data.email && data.token ? { email: String(data.email), token: String(data.token) } : null;
    } catch { return null; }
  }
  async function info() {
    const a = await read();
    return { email: a ? a.email : '', hasToken: Boolean(a), canEncrypt: await crypto.isAsyncEncryptionAvailable() };
  }
  // Empty token keeps the saved one (the screen never shows it back). Both empty forgets it.
  async function write({ email, token }) {
    email = String(email || '').trim();
    token = String(token || '').trim();
    if (!email && !token) { try { fs.unlinkSync(file()); } catch { /* none */ } return info(); }
    const old = await read();
    if (!token && old) token = old.token;
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error('E-mail do Jira inválido.');
    if (!token) throw new Error('Cole o token de API do Jira.');
    if (!(await crypto.isAsyncEncryptionAvailable())) throw new Error('Este sistema não oferece cofre de senhas; o token não foi salvo.');
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(file(), await crypto.encryptStringAsync(JSON.stringify({ email, token })));
    return info();
  }
  return { read, info, write };
}

module.exports = { create };
