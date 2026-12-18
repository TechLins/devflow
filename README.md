# DevFlow

App de desktop (Windows, macOS e Linux) para os devs seguirem o fluxo de branches do time sem decorar comandos: Git Flow adaptado, em que **finalizar abre PR em vez de fazer merge**. O merge continua sendo do PO no GitHub.

> Versão de teste (0.1.0). Uso no time depende da aprovação do diretor.

## O que faz

| Área | O que tem |
|---|---|
| **Revisar PRs** | PRs com revisão pedida a você ou ao seu time e os seus PRs, com link para o Jira. Contador vermelho no app e no ícone perto do relógio, e notificação do sistema quando chega um PR novo para revisar |
| **Repositórios** | Os clones das pastas que você escolher, com a branch atual e um ponto amarelo quando há alterações |
| **Iniciar** | Feature, Fix ou Hotfix pelo id do Jira (`DJB-123 ajuste no bolao`) ou colando o campo Branch (`feature/DJB-123-ajuste-no-bolao`). Cria a branch a partir da `main` remota e publica no GitHub. Dá para criar a mesma branch em vários repositórios de uma vez |
| **Alterações e commit** | Lista dos arquivos alterados, commit no padrão Conventional Commits com `Refs: DJB-123` automático, e descartar arquivos (com confirmação) |
| **Enviar / Atualizar com a main** | Envia os commits da branch e traz a `main` para a branch. Se der conflito, cancela e avisa |
| **Finalizar** | Envia e abre o PR: feature e fix para a `develop`; hotfix dois PRs, para a `main` e para a `develop`. Se o PR já existe, mostra o link. Nunca faz merge |
| **Fechar** | Quando todos os PRs da branch têm merge, volta para a `main` e apaga a branch do computador |

| Tipo | Quando | Sai de | Finalizar abre PR para |
|---|---|---|---|
| `feature/DJB-123-descricao` | História e Tarefa | `main` | `develop` |
| `fix/DJB-123-descricao` | Bug | `main` | `develop` |
| `hotfix/DJB-123-descricao` | Bug crítico em produção, por decisão do PO | `main` | `main` e `develop` |

O DevFlow não faz push direto para `main` nem `develop`.

## Requisitos

- **Git**
- **GitHub CLI** (`gh`) com login: `gh auth login`. Em Configurações, o botão "Fazer login no GitHub" abre o terminal com esse comando.
- Os repositórios clonados com `origin` no GitHub.

O DevFlow usa o git e o login do `gh` do próprio computador; não guarda senha nem token.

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
