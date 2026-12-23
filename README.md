# Manager

UI web para conversar com o **Claude Code** (usando a sua assinatura claude.ai) de qualquer dispositivo — celular,
tablet ou outro PC. O Claude roda na sua máquina: fechar a aba não interrompe o trabalho, e você retoma de onde parou.

> Feito para uso pessoal em uma máquina Linux. Ele dá acesso total ao PC (arquivos, terminal, SSH) a quem fizer login:
> **nunca exponha na internet aberta** — use rede local ou uma VPN como o [Tailscale](https://tailscale.com).

## O que tem

- **Várias conversas em paralelo**, cada uma com sua sessão, pasta de trabalho, modelo e esforço; fila de mensagens,
  mensagem nova entra no meio do turno (entre uma ferramenta e outra) e **retomada automática** se o serviço reiniciar.
- **UI v3** (Preact + Vite + TypeScript) **renderizada no servidor (SSR)**: abre já com a lista e as últimas mensagens,
  URLs próprias (`/c/<id>`, `/central`, `/arquivos`, `/terminal`, `/whatsapp`, `/agenda`, `/pessoas`), mensagens
  paginadas e cartões de ferramenta leves (o detalhe é buscado ao abrir). A UI antiga continua em `/v2`.
- **Central**: todas as sessões em cartões ("trabalhando agora", "esperando você"), histórico de notificações, lido/não lido
  sincronizado entre aparelhos.
- **`/goal <condição>`**: objetivo nativo do Claude Code; a cada parada um verificador confere a condição e reabre o turno.
  Detecta laço sem progresso e pausa.
- **Subagentes visíveis**: dá para abrir e ler o que cada agente está fazendo.
- **Busca por similaridade** (`search.mjs`): resumo/palavras-chave por conversa (Claude Haiku) + vetores `bge-m3` do Ollama,
  misturados com busca literal. `Ctrl+K` busca conversas, skills, hosts SSH e ações.
- **Explorador de arquivos**, upload/download, prévia (imagem, PDF, áudio, vídeo, markdown) e "abrir no PC".
- **Terminais** no navegador (shell local ou SSH para os hosts do `~/.ssh/config`), via xterm.js.
- **Catálogo de integrações**: MCPs conectados, skills, chaves SSH, serviços do systemd e Tailscale.
- **Uso da assinatura** (janela de 5 h e semanal) com a taxa de consumo.
- **Notificações** no navegador e web push (funciona com o app instalado como PWA, inclusive no iPhone).
- **Voz**: ditado transcrito localmente com Whisper (opcional, GPU NVIDIA).
- **Agenda** (iCal secreto do Google Agenda) e **WhatsApp unificado** (somente leitura, SQLite do
  [whatsapp-mcp](https://github.com/lharries/whatsapp-mcp)), ambos opcionais.
- **Painéis embutidos** na conversa (bloco ```` ```painel ```` ) e prévia de arquivos (bloco ```` ```arquivo ```` ).
- **Modo `/qwen`**: um modelo local sem filtro (llama.cpp na GPU) com **sandbox Docker própria e saída só pelo Tor**
  (ver abaixo). As sessões do Claude que ele abre são restritas (sem Bash, escrita, MCPs nem Chrome).
- Módulos opcionais: **desktop-mcp** (computer use no X11), **operador** (agent-desktop via acessibilidade),
  **email-mcp** (várias contas Gmail por IMAP/SMTP), **reuniao-bot** (entra no Meet, grava o áudio, transcreve e resume),
  **fila-whats** (fila de respostas do WhatsApp que só envia quando você aperta Enter), **claude-fora** (agentes longos
  fora do serviço, via `systemd-run`).

## Requisitos

- Linux com `systemd` (testado no Ubuntu 22.04)
- Node.js 22+
- [Claude Code](https://docs.claude.com/en/docs/claude-code) instalado e logado (`claude` em `~/.local/bin/claude`)
- Python 3 (terminais; STT e módulos opcionais)
- Opcional: Docker (qwen-box + Tor), GPU NVIDIA (voz e `/qwen`), Ollama com `bge-m3` (busca semântica), Tailscale

## Instalação

```bash
git clone https://github.com/batmar125/manager.git ~/manager
cd ~/manager
npm install
(cd ui && npm install && npm run build)   # gera public/v3 (cliente) e public/v3-ssr (SSR)
cp CLAUDE.example.md CLAUDE.md            # instruções do assistente; adapte ao seu caso
node server.mjs
```

Na primeira execução é criado `state/token` com um token aleatório. Abra `http://<sua-máquina>:7777/?t=<token>`
(o cookie fica salvo) ou entre na tela de login com o token ou com a senha do seu usuário Linux.

```bash
cat ~/manager/state/token
```

Depois de mudar algo em `ui/src`, rode `npm run build` em `ui/`: o servidor recarrega o SSR sozinho, sem reiniciar.

### Rodando como serviço

```bash
mkdir -p ~/.config/systemd/user
cp deploy/manager.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now manager
loginctl enable-linger "$USER"   # continua rodando sem sessão aberta
```

Processos filhos do serviço morrem quando ele reinicia. Para tarefas longas use `bin/claude-fora` (sobe um Claude numa
unidade `systemd-run` própria) e `tools/restart-quando-livre.sh` (reinicia o manager só quando nenhum turno está rodando).

### VPN / HTTPS (necessário para microfone e web push no celular)

Instale o Tailscale e publique o manager só dentro da sua tailnet:

```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
tailscale serve --bg --https=8443 http://127.0.0.1:7777
```

e defina `MANAGER_HTTPS_URL=https://<máquina>.<tailnet>.ts.net:8443` e `MANAGER_REDIRECT_HOSTS=<máquina>,<ip-tailscale>`
no serviço, para que acessos por HTTP sejam redirecionados ao HTTPS.

### Web push (opcional)

```bash
npx web-push generate-vapid-keys --json > state/vapid.json
```

Defina `MANAGER_PUSH_CONTACT` (`mailto:voce@exemplo.com` ou uma URL `https://`) — o Safari/iOS recusa contatos inválidos.

### Voz / transcrição (opcional, GPU NVIDIA)

```bash
cd stt
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
cp ../deploy/manager-stt.service ~/.config/systemd/user/
systemctl --user enable --now manager-stt
```

Ouve só em `127.0.0.1:7778`; o modelo padrão é `large-v3-turbo` (`STT_MODEL` muda). Sem GPU, `stt/cpu_transcribe.py`
transcreve arquivos pela CPU.

### Agenda (opcional)

Cole o "endereço secreto no formato iCal" do Google Agenda em `state/agenda.ics-url`.

## Modo `/qwen`: modelo local + qwen-box no Tor

Na conversa, `/qwen` liga um modelo local (llama.cpp em `127.0.0.1:7801`) que age como agente de código; `/qwen-off`
tira da GPU. As ferramentas dele (`run_code`, `read_file`, `write_file`, `edit_file`, `list_files`, `grep`) rodam no
**qwen-box**, um Ubuntu 22.04 em Docker (usuário `qwen` com sudo dentro, sem `NET_ADMIN`/`NET_RAW`):

- `/work` = `qwen/sandbox` (uma pasta por conversa + históricos em `_conversas/*.md`).
- O seu home fica montado **somente leitura** em `/mnt/host/home`, com os segredos escondidos: `box/scan_mascaras.py`
  gera `box/mascaras.list` (pastas de credencial, `.env`, chaves, e varredura de conteúdo por `sk-ant-`, `ghp_`, AKIA,
  PEM, URLs com senha…). O timer `qwen-box-scan` refaz a lista às 04h e recria o container se ela mudar.
- **Toda a saída do box passa pelo Tor**: o gateway `qwen-tor` (Alpine + tor, `box/tor/`) é a rota padrão do box na rede
  `qwen-net` (172.31.250.0/24; box `.2`, tor `.3`). TCP vai para o `TransPort` 9040, DNS para o `DNSPort` (`.onion`
  funciona); UDP e ICMP morrem. Um container auxiliar aplica iptables no netns do box e rejeita rede local (10/8,
  172.16/12, 192.168/16), Tailscale (100.64/10), link-local e o DNS embutido do Docker (127.0.0.11, que vazaria pelo host).
  O `sudo` de dentro do box não desfaz essas regras.
- Portas 7900–7919 do box ficam publicadas em `127.0.0.1` (e no IP Tailscale do host, se houver), para servidores que o
  modelo sobe.

Instalação (GPU NVIDIA com ~17,5 GB livres, CUDA 12.x, Docker com o seu usuário no grupo `docker`):

```bash
cd ~/manager/qwen
CUDA_HOME=/usr/local/cuda-12.8 CUDA_ARCH=86 ./build-llama.sh   # 86 = RTX 30xx; 89 = 40xx
QWEN_MODEL_DIR=~/models/qwen ./download.sh                    # modelo GGUF, com retomada
box/box.sh build        # imagem do qwen-box
box/box.sh up           # rede, gateway Tor, máscaras, container e firewall
box/box.sh tor          # confere a saída: {"IsTor":true,...}
box/box.sh tor off      # saída direta (ainda sem LAN); "tor on" volta ao Tor
box/box.sh status | shell | scan | fw | down

cp ../deploy/qwen-*.service ../deploy/qwen-box-scan.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now qwen-egress qwen-box-scan.timer   # qwen-llm sobe sob demanda pelo /qwen
```

Variáveis: `QWEN_PUBLIC_HOST` (nome anunciado ao modelo para as portas publicadas; padrão `hostname`), `QWEN_MASK_DIRS`
(pastas extras a esconder, relativas ao home), `QWEN_MODEL_DIR`, `CUDA_HOME`, `CUDA_ARCH`.
`qwen/patches/` é só histórico das mudanças; não precisa rodar numa instalação nova.

## Módulos opcionais

| Módulo | O que faz | Ligar |
|---|---|---|
| `desktop-mcp/` | MCP stdio de computer use no X11 (screenshot, clique, digitação, janelas). Precisa de `xdotool`, ImageMagick, `wmctrl` | `claude mcp add desktop -- python3 ~/manager/desktop-mcp/server.py` |
| `operador/` | Lançador do MCP do [agent-desktop](https://github.com/vercel-labs/agent-desktop) em modo headless (AT-SPI). Espera o binário em `operador/agent-desktop/target/release/` | `claude mcp add operador -- python3 ~/manager/operador/operador-mcp.py` |
| `email-mcp/` | Várias contas Gmail/Workspace por IMAP/SMTP (senha de app). Envio a terceiros exige `confirmado_pelo_usuario=True` | `cp email-mcp/email-contas.example.json state/email-contas.json` e `claude mcp add email -- uv run --directory ~/manager/email-mcp python main.py` |
| `reuniao-bot/` | Conta Google própria entra no Meet (câmera/mic desligados), grava só o áudio, transcreve no STT e manda o resumo a um grupo de WhatsApp configurado. Ver `reuniao-bot/README.md` | `cp reuniao-bot/config.example.json reuniao-bot/config.json`; unit `reuniao-bot-agenda` |
| `fila-whats/` | Fila de rascunhos de resposta com o histórico real do chat; envia pelo whatsapp-bridge só quando você aperta Enter | unit `fila-whats` (porta 7796) e `MANAGER_FILA_URL=http://127.0.0.1:7796` no manager |

As units ficam em `deploy/` e usam `%h/manager`; se o seu `node` vier do nvm, ajuste o caminho do `ExecStart`.

## Configuração

Tudo por variável de ambiente; nenhuma é obrigatória.

| Variável | Padrão | Para quê |
|---|---|---|
| `MANAGER_PORT` | `7777` | porta HTTP |
| `MANAGER_HOST` | `0.0.0.0` | interface de escuta |
| `MANAGER_USER_NAME` | `o usuário` | como os avisos/hooks chamam o dono da máquina |
| `CLAUDE_BIN` | `~/.local/bin/claude` | binário do Claude Code |
| `STT_URL` | `http://127.0.0.1:7778` | servidor de transcrição |
| `MANAGER_HTTPS_URL` | — | URL HTTPS para onde redirecionar |
| `MANAGER_REDIRECT_HOSTS` | — | hosts (separados por vírgula) que são redirecionados ao HTTPS |
| `MANAGER_PUSH_CONTACT` | `mailto:admin@localhost` | contato VAPID do web push |
| `MANAGER_WA_STORE` | `~/apps/whatsapp-mcp/whatsapp-bridge/store` | pasta do SQLite do whatsapp-bridge |
| `MANAGER_CRM_SSH` / `MANAGER_CRM_CMD` | — | host SSH e comando `psql` de um CRM com conversas de WhatsApp (avançado) |
| `MANAGER_TAREFAS_URL` | — | app de tarefas externo, servido em `/eu/` atrás do mesmo login |
| `MANAGER_FILA_URL` | — | fila-whats, servida em `/fila/` atrás do mesmo login |
| `MANAGER_PROXIES` | — | painéis extras `nome=http://127.0.0.1:porta,...`, servidos em `/<nome>/` |
| `MANAGER_METAS_DIR` | `state/metas` | `metas.html`/`metas.json` do painel de metas |
| `MANAGER_AGENDA_TRABALHO` | regex genérica | palavras que marcam um evento como trabalho |
| `MANAGER_AGENDA_UNIVERSIDADE` | regex genérica | palavras que marcam um evento como faculdade |

## Estrutura

```
server.mjs         servidor HTTP (Agent SDK do Claude, SSE, SSR da v3, terminais, arquivos, push)
search.mjs         busca por similaridade das conversas
agenda.mjs         leitor de iCal com recorrências
ui/                UI v3 (Preact + Vite + TS, SSR) — build em public/v3 e public/v3-ssr
public/            UI v2 (HTML/JS puro, em /v2), login, service worker + vendor (xterm.js, marked, DOMPurify)
qwen/              modo /qwen: cliente do llama-server, qwen-box (Docker) e gateway Tor
term/ptybridge.py  ponte de pseudo-terminal
stt/               servidor de transcrição (faster-whisper)
desktop-mcp/ operador/ email-mcp/ reuniao-bot/ fila-whats/   módulos opcionais
bin/ tools/        claude-fora, reinício seguro, reindexação da busca
deploy/            units do systemd
state/             (gerado) token, conversas, notificações — não versionado
workspace/         (gerado) arquivos de trabalho do assistente — não versionado
```

## Segurança

- Quem faz login tem o mesmo poder que o seu usuário Linux. Use só em rede confiável/VPN.
- O token fica em `state/token` (modo 600); 5 senhas erradas por IP em 10 min bloqueiam o login.
- O servidor remove `ANTHROPIC_API_KEY` do ambiente para que o uso vá sempre para a assinatura.
- O `/qwen` nunca recebe os poderes do manager: ferramentas só no qwen-box, home só leitura com segredos mascarados,
  saída pelo Tor e sem acesso à rede local.
- `state/` e `workspace/` estão no `.gitignore`: nunca versione esses diretórios.

## Licença

MIT
