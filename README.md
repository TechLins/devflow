# DevFlow

App de desktop (Windows, macOS e Linux) para os devs seguirem o fluxo de branches do time sem decorar comandos: Git Flow adaptado, em que **finalizar abre PR em vez de fazer merge**. O merge continua sendo do PO no GitHub.

> Versão 0.5.6, em teste com o time. Repositório privado da TechLins.

Exclusivo da TechLins: só lista repositórios com remoto em `github.com/TechLins/*` e só busca PRs da organização TechLins (constante `githubOrg` no package.json). Iniciar e Finalizar recusam repositórios de fora.

## Como instalar

Recomendado, sem instalador `.exe` (o antivírus não bloqueia). No Prompt de Comando ou Cmder:

```
gh repo clone TechLins/devflow "%LOCALAPPDATA%\DevFlow-src" & node "%LOCALAPPDATA%\DevFlow-src\scripts\instalar.js"
```

No PowerShell:

```
gh repo clone TechLins/devflow "$env:LOCALAPPDATA\DevFlow-src"; node "$env:LOCALAPPDATA\DevFlow-src\scripts\instalar.js"
```

Mac, Linux, o instalador `.exe`/`.dmg` e o primeiro uso: **[INSTALAR.md](INSTALAR.md)**.

Os instaladores são gerados pelo GitHub Actions (`.github/workflows/instaladores.yml`) a cada tag `v*` enviada, e anexados na Release da tag.

## O que faz

| Área | O que tem |
|---|---|
| **Revisar PRs** | PRs com revisão pedida a você ou ao seu time e os seus PRs, com link para o Jira. Contador vermelho no app e no ícone perto do relógio, e notificação do sistema quando chega um PR novo para revisar |
| **Repositórios** | Os clones das pastas que você escolher, com a branch atual e um ponto amarelo quando há alterações |
| **Iniciar** | Feature, Fix ou Hotfix colando o campo Branch do Jira (`feature/DJB-123-ajuste-no-bolao`) ou pelo id (`DJB-123 ajuste no bolao`). Ao digitar o id, mostra as branches dessa issue que já existem nos repositórios. Publica a branch no GitHub e cria a mesma branch em vários repositórios de uma vez. Opcional: com o e-mail e token do Jira do dev (Configurações), lê o campo Branch, título e status ao digitar o id |
| **Branches** | Cada branch do fluxo com os repositórios que têm ela: branch atual, commits para enviar, alterações e PRs. Marque os repositórios e faça a mesma ação em todos: trocar, enviar, finalizar (abrir os PRs) e fechar |
| **Alterações e commit** | Lista dos arquivos alterados, commit no padrão Conventional Commits com `Refs: DJB-123` automático, e descartar arquivos (com confirmação) |
| **Enviar / Atualizar** | Envia os commits da branch e traz a branch de origem (`main` ou `develop`) para a branch. Se der conflito, cancela e avisa |
| **Finalizar** | Envia e abre o PR: feature e fix para a `develop`; hotfix para a `main`. Se o PR já existe, mostra o link. Nunca faz merge |
| **Atualização** | Confere a cada 4 horas a Release mais nova deste repositório (pelo login do `gh`) e mostra "Atualizar agora": no Windows baixa e instala com um clique; no Mac abre o `.dmg`; no Linux troca o AppImage |
| **Fechar** | Quando todos os PRs da branch têm merge, volta para a `main` e apaga a branch do computador |

| Tipo | Quando | Sai de | Finalizar abre PR para |
|---|---|---|---|
| `feature/DJB-123-descricao` | História e Tarefa | `main` | `develop` |
| `fix/DJB-123-descricao` | Bug | `develop` | `develop` |
| `hotfix/DJB-123-descricao` | Bug crítico em produção, por decisão do PO | `main` | `main` |

O DevFlow não faz push direto para `main` nem `develop`.

## Requisitos

- **Git**
- **GitHub CLI** (`gh`) com login: `gh auth login`. Em Configurações, o botão "Fazer login no GitHub" abre o terminal com esse comando.
- Os repositórios clonados com `origin` no GitHub.

O DevFlow usa o git e o login do `gh` do próprio computador; não guarda senha nem token, do GitHub; o token do Jira, se o dev quiser usar, fica criptografado pelo sistema.

## Configuração

Em **Configurações**: as pastas onde estão os clones (ex.: `C:\dev\provtech`), os nomes das branches (`main`, `develop`), o endereço do Jira (para os links das issues), de quanto em quanto tempo verificar os PRs e as notificações. Fica em `%APPDATA%\DevFlow\config.json` (Windows), `~/Library/Application Support/DevFlow` (macOS) ou `~/.config/DevFlow` (Linux).

Fechar a janela deixa o DevFlow no ícone perto do relógio, ainda verificando os PRs. Para sair, use o menu do ícone.

## Desenvolvimento

```
npm install
npm test          # testes com repositórios git de verdade e um gh simulado, sem rede
npm run app       # abre o app a partir do código
npm run dist      # gera o instalador do sistema atual em dist/
```
