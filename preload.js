'use strict';
// The only bridge between the window and the app: a fixed list of calls, no Node in the page.
const { contextBridge, ipcRenderer } = require('electron');

const CALLS = [
  'app:info', 'github:check', 'github:login', 'config:get', 'config:set', 'folder:pick',
  'repos:list', 'repo:status', 'repo:open', 'repo:terminal', 'repo:code', 'repo:fetch', 'repo:branches',
  'flow:start', 'flow:commit', 'ai:suggest', 'ai:cancel', 'dash:work', 'sync:can', 'sync:list', 'sync:run', 'sync:repos', 'sync:watch', 'flow:push', 'flow:update', 'flow:finish', 'flow:close', 'flow:switch', 'flow:pull', 'flow:discard',
  'inbox:get', 'inbox:check', 'open:url',
  'branches:all', 'branch:state', 'branch:find',
  'update:get', 'update:check', 'update:install',
  'jira:issue', 'jira:search', 'branch:list', 'jira:test', 'jira:auth', 'jira:setAuth',
];

contextBridge.exposeInMainWorld('devflow', {
  call: (name, arg) => (CALLS.includes(name) ? ipcRenderer.invoke(name, arg) : Promise.reject(new Error('Chamada desconhecida'))),
  on: (event, fn) => {
    if (!['inbox', 'nav', 'update', 'sync'].includes(event)) return;
    ipcRenderer.on(event, (_e, data) => fn(data));
  },
});
