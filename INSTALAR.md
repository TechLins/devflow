# Como instalar o DevFlow

O DevFlow é exclusivo da TechLins: mostra só os repositórios e os PRs da organização TechLins no GitHub. Sua conta do GitHub precisa ter acesso à TechLins.

O DevFlow é o app do time para seguir o fluxo de branches: iniciar e finalizar feature, fix e hotfix pelo campo Branch do Jira, com PR em vez de merge. O merge continua sendo do PO.

## 1. Antes de instalar

- **Git** instalado: https://git-scm.com
- **GitHub CLI** (`gh`) instalado e com login. Instale em https://cli.github.com e rode no terminal:

  ```
  gh auth login
  ```

  Escolha GitHub.com, HTTPS e "Login with a web browser". O DevFlow usa esse login; ele não guarda senha nem token.
- Os repositórios do projeto já clonados numa pasta (ex.: `C:\dev\provtech`).
- **Node.js 20 ou mais novo**: https://nodejs.org (versão LTS).

## 2. Instalar pela linha de comando (recomendado)

Não usa instalador `.exe`, então o antivírus não bloqueia. Baixa o código da TechLins com o seu login do `gh`, instala as dependências e cria o atalho **DevFlow**.

**Windows, no Prompt de Comando (cmd) ou Cmder** (prompt `>` ou `λ`):

```
gh repo clone TechLins/devflow "%LOCALAPPDATA%\DevFlow-src" & node "%LOCALAPPDATA%\DevFlow-src\scripts\instalar.js"
```

**Windows, no PowerShell** (prompt `PS C:\...>`):

```
gh repo clone TechLins/devflow "$env:LOCALAPPDATA\DevFlow-src"; node "$env:LOCALAPPDATA\DevFlow-src\scripts\instalar.js"
```

**Windows, no Git Bash:**

```
gh repo clone TechLins/devflow "$LOCALAPPDATA/DevFlow-src"; node "$LOCALAPPDATA/DevFlow-src/scripts/instalar.js"
```

Use a linha do terminal que você tem aberto: cada terminal escreve a pasta de um jeito.

O atalho aparece no menu Iniciar e na área de trabalho.

**macOS e Linux** (Terminal):

```
gh repo clone TechLins/devflow ~/.devflow-src; node ~/.devflow-src/scripts/instalar.js
```

No Linux o DevFlow aparece no menu de aplicativos; no Mac fica `~/Applications/DevFlow.command` (abra pelo Finder ou arraste para o Dock).

Na primeira vez leva alguns minutos (baixa o Electron). Se a pasta já existir, o `gh repo clone` avisa que ela existe e o script só atualiza: pode rodar o mesmo comando de novo sem problema.

## 3. Ou instalar pelo instalador

Se preferir, baixe o instalador do seu sistema em [Releases](https://github.com/TechLins/devflow/releases/latest):

| Sistema | Arquivo |
|---|---|
| Windows | `DevFlow-Setup-<versão>.exe` |
| macOS (Apple Silicon e Intel) | `DevFlow-<versão>-arm64.dmg` ou `DevFlow-<versão>-x64.dmg` |
| Linux | `DevFlow-<versão>.AppImage` ou `devflow_<versão>_amd64.deb` |

**Windows.** Abra o `.exe` e siga o assistente. O instalador ainda não tem assinatura digital: o SmartScreen pode mostrar **"O Windows protegeu o computador"** (clique em **Mais informações** → **Executar assim mesmo**) e o antivírus pode bloquear. Se bloquear, use a linha de comando (passo 2).

**macOS.** Abra o `.dmg` e arraste o DevFlow para Aplicativos. Na primeira vez, clique com o botão direito no app e escolha **Abrir**.

**Linux.** AppImage: `chmod +x DevFlow-*.AppImage` e abra. Debian/Ubuntu: `sudo apt install ./devflow_*_amd64.deb`.

## 4. Primeiro uso

1. Abra o DevFlow. Em **Configurações**, confira se aparece "Logado como @seu-usuario" no GitHub.
2. O Jira aparece como link para abrir a issue. O token do Jira é opcional (passo 4).
3. Em **Pastas dos repositórios**, adicione a pasta dos clones (ex.: `C:\dev\provtech`) e clique em **Salvar**. Depois disso o DevFlow abre sempre no **Início**: um resumo com os PRs esperando a sua revisão, os seus PRs abertos (aprovado, mudanças pedidas, com conflito, checks falhando), as branches em andamento por issue, as que já tiveram merge e podem ser fechadas, o que pede atenção (ex.: branch atrás da main) e, com o token do Jira, as suas issues abertas com o botão Iniciar.
4. (Opcional) Para o DevFlow preencher a branch sozinho ao digitar o id da issue, abra **Configurações → Jira: preencher a branch pelo id**, informe seu e-mail do Jira e um token de API (crie em https://id.atlassian.com/manage-profile/security/api-tokens) e clique em **Testar conexão**. O token fica criptografado só no seu computador e o DevFlow só lê a issue. Sem isso, você cola o campo Branch.
5. Para começar uma issue: abra o repositório, clique em **Iniciar Feature / Fix / Hotfix** e comece a digitar o id ou parte do nome (ex.: `DJB`). O DevFlow sugere as branches que já existem nos repositórios e, com o token do Jira, as suas issues abertas com o campo Branch. Escolha com as setas e Enter, ou cole o campo Branch. Marque os outros repositórios que a issue também mexe.
6. Para acompanhar a mesma branch em vários repositórios e finalizar em todos de uma vez, use **Branches** no menu. Cada tela abre numa aba no topo, como no navegador: clique num repositório (no menu ou na tela Branches) para abrir a aba dele. Trocar de aba não busca nada de novo; use ↻ ou Atualizar quando quiser. Arraste as abas para mudar a ordem. As abas abertas e a ordem voltam quando você abre o DevFlow de novo.
7. (Opcional) Para a IA sugerir a mensagem do commit, abra **Configurações → IA: sugerir a mensagem do commit** e coloque o comando da IA que você já usa no terminal. Exemplos: `claude -p` (Claude Code) ou `ollama run llama3` (Ollama, que roda no seu PC). Use só a IA que a empresa liberou.
   - Em **Alterações**, aparece o botão **✨ Sugerir com IA**.
   - Ao clicar, o DevFlow manda para a IA o diff só dos arquivos marcados e o id da issue. A IA preenche Tipo, Escopo, Descrição e Corpo.
   - Você revisa e edita antes do commit. O DevFlow nunca faz commit sozinho.
   - O DevFlow não guarda chave de IA. Com IA na nuvem, o diff sai do seu PC; com Ollama, não sai.
   - Diff muito grande é cortado (a tela avisa). Se a IA não responder em 90 segundos, o DevFlow para e mostra o erro. Clique de novo no botão para cancelar.

| Tipo | Sai de | Finalizar abre PR para |
|---|---|---|
| feature | main | develop |
| fix | develop | develop |
| hotfix | main | main |

O dev nunca faz merge: o DevFlow só abre o PR. O merge é do PO.

Fechar a janela deixa o DevFlow no ícone perto do relógio, avisando quando chega PR para você revisar. Para sair, use o menu desse ícone.

## Devops: levar a main para a develop

Depois que um hotfix/ ou release/ entra na main, a develop precisa receber a main. O DevFlow faz isso direto, sem PR, só para o devops.

- **Quem vê:** quem tem permissão admin ou maintain no repositório da TechLins. Se em **Configurações → Devops** o time estiver preenchido (ex.: `devops`), vale quem é desse time no GitHub. Para os outros devs nada aparece.
- **Card no Início, "Levar a main para a develop":**
  - **Por branch (padrão):** uma linha por hotfix/ ou release/, da mais antiga para a mais nova, com todos os repositórios em que ela entrou na main e ainda falta na develop.
  - **Merge na develop:** leva aquela branch para a develop em todos esses repositórios de uma vez. O resultado aparece em cada repositório: feito, conflito ou recusado.
  - Se no mesmo repositório houver hotfix/release mais antigos ainda pendentes, a linha avisa que eles vêm junto.
  - A visão **por repositório** continua disponível no mesmo card, e **Fazer em todos** leva a main inteira.
- **Como faz:**
  - O DevFlow trabalha numa cópia temporária da develop, então a sua branch atual e as suas alterações não mudam.
  - Faz `git merge --no-ff` da main e envia para a develop.
  - Na primeira vez, pede confirmação.
- **Conflito:** nada é enviado e o card mostra os arquivos para resolver na mão.
- **Envio recusado:** a sua conta precisa poder passar pela proteção (bypass) da develop no GitHub.
- **Marcar no PR, antes do merge:** nos PRs de hotfix/ ou release/ para a main, em Revisar PRs e no card "Para eu revisar" do Início, o devops vê a caixa **Levar para a develop quando tiver merge**.
  - Ao marcar, o PR ganha o selo "vai para a develop após o merge" e aparece no card do Início, onde dá para desmarcar.
  - A cada verificação de PRs, o DevFlow confere os marcados. Quando o PR tiver merge na main, ele leva aquela branch para a develop em todos os repositórios com a mesma branch e avisa o resultado por repositório.
  - Se o PR for fechado sem merge, a marcação some.
- **PRs para a main com merge commit:** use "Create a merge commit", não squash nem rebase. É pela mensagem do merge que o DevFlow reconhece o nome da branch.
- **Automático (opcional, desligado por padrão):** em Configurações → Devops, marque **Fazer sozinho**. A cada 10 minutos, se entrou hotfix ou release novo na main, o DevFlow faz o merge na develop e avisa. Conflito vira aviso.

## Atualizar

A partir da 0.5.0, o DevFlow confere sozinho (ao abrir e a cada 4 horas) se saiu versão nova e mostra o aviso **"DevFlow x.y.z disponível"** no menu à esquerda, com o botão **Atualizar agora**. Também dá para conferir em Configurações → **Verificar atualização**.

- **Instalado pela linha de comando:** um clique. Ele fecha, baixa a versão nova do código e abre de novo (sem instalador).
- **Windows (instalador):** um clique. O DevFlow baixa o instalador, fecha, instala por cima e abre de novo.
- **macOS:** ele baixa e abre o `.dmg`; arraste o DevFlow para Aplicativos, substituindo o antigo.
- **Linux AppImage:** troca o arquivo e abre de novo. **.deb:** mostra o comando `sudo apt install` para rodar no terminal.

As configurações ficam. Se você está na 0.4.x, instale a 0.5.0 uma vez pelo instalador da Release; dali em diante o aviso aparece sozinho.

## Problemas

Se o antivírus ou o Windows bloquear o instalador `.exe`, instale pela linha de comando (passo 2). Se algo não funcionar, fale com o PO (Rafael Freire).
