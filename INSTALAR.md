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

## 2. Baixar o instalador

Abra a página de [Releases](../../releases) do repositório (https://github.com/TechLins/devflow/releases), pegue a versão mais nova e baixe o arquivo do seu sistema:

| Sistema | Arquivo |
|---|---|
| Windows | `DevFlow-Setup-<versão>.exe` |
| macOS (Apple Silicon e Intel) | `DevFlow-<versão>-arm64.dmg` ou `DevFlow-<versão>-x64.dmg` |
| Linux | `DevFlow-<versão>.AppImage` ou `devflow_<versão>_amd64.deb` |

## 3. Instalar

**Windows.** Abra o `.exe` e siga o assistente. Não pede administrador: instala só para o seu usuário, cria o atalho no menu Iniciar e na área de trabalho e aparece em "Aplicativos instalados" para desinstalar.
O instalador ainda não tem assinatura digital. Se aparecer **"O Windows protegeu o computador"**, clique em **Mais informações** e depois em **Executar assim mesmo**. Se o Windows bloquear de vez ("Controle Inteligente de Aplicativos" ligado), veja "Problemas" no fim desta página.

**macOS.** Abra o `.dmg` e arraste o DevFlow para Aplicativos. Na primeira vez, clique com o botão direito no app e escolha **Abrir** (ou vá em Ajustes do Sistema → Privacidade e Segurança → **Abrir assim mesmo**).

**Linux.** AppImage: `chmod +x DevFlow-*.AppImage` e abra. Debian/Ubuntu: `sudo apt install ./devflow_*_amd64.deb`.

## 4. Primeiro uso

1. Abra o DevFlow. Em **Configurações**, confira se aparece "Logado como @seu-usuario" no GitHub.
2. O Jira aparece como link para abrir a issue. O token do Jira é opcional (passo 4).
3. Em **Pastas dos repositórios**, adicione a pasta dos clones (ex.: `C:\dev\provtech`) e clique em **Salvar**.
4. (Opcional) Para o DevFlow preencher a branch sozinho ao digitar o id da issue, abra **Configurações → Jira: preencher a branch pelo id**, informe seu e-mail do Jira e um token de API (crie em https://id.atlassian.com/manage-profile/security/api-tokens) e clique em **Testar conexão**. O token fica criptografado só no seu computador e o DevFlow só lê a issue. Sem isso, você cola o campo Branch.
5. Para começar uma issue: abra o repositório, clique em **Iniciar Feature / Fix / Hotfix** e comece a digitar o id ou parte do nome (ex.: `DJB`). O DevFlow sugere as branches que já existem nos repositórios e, com o token do Jira, as suas issues abertas com o campo Branch. Escolha com as setas e Enter, ou cole o campo Branch. Marque os outros repositórios que a issue também mexe.
6. Para acompanhar a mesma branch em vários repositórios e finalizar em todos de uma vez, use **Branches** no menu.

| Tipo | Sai de | Finalizar abre PR para |
|---|---|---|
| feature | main | develop |
| fix | develop | develop |
| hotfix | main | main |

O dev nunca faz merge: o DevFlow só abre o PR. O merge é do PO.

Fechar a janela deixa o DevFlow no ícone perto do relógio, avisando quando chega PR para você revisar. Para sair, use o menu desse ícone.

## Atualizar

A partir da 0.5.0, o DevFlow confere sozinho (ao abrir e a cada 4 horas) se saiu versão nova e mostra o aviso **"DevFlow x.y.z disponível"** no menu à esquerda, com o botão **Atualizar agora**. Também dá para conferir em Configurações → **Verificar atualização**.

- **Windows:** um clique. O DevFlow baixa o instalador, fecha, instala por cima e abre de novo.
- **macOS:** ele baixa e abre o `.dmg`; arraste o DevFlow para Aplicativos, substituindo o antigo.
- **Linux AppImage:** troca o arquivo e abre de novo. **.deb:** mostra o comando `sudo apt install` para rodar no terminal.

As configurações ficam. Se você está na 0.4.x, instale a 0.5.0 uma vez pelo instalador da Release; dali em diante o aviso aparece sozinho.

## Problemas

Se o Windows bloquear o instalador de vez ou algo não funcionar, fale com o PO (Rafael Freire).
