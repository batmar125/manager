# reuniao-bot — o manager entra no Meet, grava o áudio e resume

A conta Google do bot (`config.json` → `conta`), num perfil de Chrome só dela
(`perfil/`, nunca o Chrome pessoal), entra na reunião do Google Meet com **câmera e microfone desligados** e pede para
participar. O bot grava só o áudio da reunião, transcreve na GPU e manda o resumo (decisões, tarefas com dono e
prazo, números citados) ao seu grupo de WhatsApp de resposta (`config.json` → `grupo_resposta`). Não manda nada a terceiros.

Primeiro uso: `cp config.example.json config.json` e preencha `conta` e `grupo_resposta` (o JID do grupo sai do
bridge do WhatsApp, ex.: `GET 127.0.0.1:18091/api/chats`). Dependências: Python 3.10+, `playwright` (Python) com o
Google Chrome do sistema, PulseAudio (`pactl`), `ffmpeg`, Node (para o `agenda.mjs` do manager), o bridge do WhatsApp
(`whatsapp-mcp`) em 18091 e o STT do manager em 7778.

## Comandos (`reuniao-bot`, link em `~/.local/bin`)

| Comando | Faz |
|---|---|
| `reuniao-bot login` | mostra o comando que abre o perfil do bot na tela do PC (DISPLAY=:1). Você faz o login; o manager não mexe na senha |
| `reuniao-bot entrar <link> [--titulo T]` | entra agora. Roda numa unidade `systemd-run` própria (`reuniao-bot-manual-HHMMSS`); `--aqui` roda no terminal; `--visivel` abre com janela no PC |
| `systemctl --user stop reuniao-bot-…` | sai da reunião na hora; o que já foi gravado é processado |
| `reuniao-bot proximas` | reuniões com Meet nos próximos 7 dias, em todos os calendários configurados |
| `reuniao-bot agenda [--uma-vez]` | laço do gatilho automático (é o que o serviço roda) |
| `reuniao-bot processar <pasta>` / `pendentes` | (re)transcreve e resume / processa o que ficou pendente |
| `reuniao-bot parar` / `retomar` | modo jogo: sai das reuniões, para a agenda e pausa / volta e processa os pendentes |
| `reuniao-bot status` | perfil, pausa, STT, unidades e as últimas reuniões |
| `reuniao-bot teste [--sem-whatsapp]` | teste ponta a ponta sem reunião (abaixo) |
| `reuniao-bot teste-meet` | abre meet.google.com no perfil do bot (sem entrar em sala) e diz se está logado |

## Como funciona

1. **Áudio isolado (PulseAudio 15.99, não PipeWire).** Cada reunião cria um sink nulo `reuniao_bot_<hash>`. O Chrome
   do bot recebe `PULSE_SINK=<esse sink>`, `PULSE_SOURCE=reuniao_bot_mudo.monitor` (um sink nulo mudo que faz papel de
   microfone) e `PULSE_PROP application.id=manager.reuniao-bot`, uma chave própria no `module-stream-restore` que não
   mexe na rota do Chrome pessoal. O ffmpeg grava **só** `reuniao_bot_<hash>.monitor` (Opus mono, 16 kHz, 24 kb/s,
   cerca de 11 MB por hora). Nunca toca no microfone nem na saída do PC.
   - Três barreiras: (a) o Playwright não dá permissão de câmera nem de microfone, então o Meet entra sem dispositivos;
     (b) a fonte do Chrome é a muda; (c) um vigia (`pactl subscribe`) move na hora qualquer stream do Chrome do bot
     que apareça fora do sink dele e restaura a saída e a entrada padrão do PC se algo as mudar
     (`module-switch-on-connect` está carregado).
   - Pegadinha resolvida: o Chrome herda o ambiente do *driver* do Playwright, não o do Python. Por isso o `env=` vai
     explícito no `launch_persistent_context`. Sem ele o áudio nascia na caixa de som do PC (visto no teste).
2. **Meet.** Chrome do sistema (138) via Playwright, headless novo, com user-agent sem "Headless" e sem
   `--enable-automation`. O bot clica em "continuar sem microfone e câmera", desliga o mic e a câmera se estiverem
   ligados, clica em "Pedir para participar" ou "Participar agora" e espera até 15 min ser admitido. Começa a gravar
   quando está na chamada e liga as legendas do Meet para guardar quem falou o quê (`legendas.json`).
   **Sai sozinho** quando: a reunião termina ou ele é removido; fica só ele por 2 min (depois de ter visto gente);
   ninguém aparece em 15 min; passa 1 h do fim marcado na agenda; ou chega a 4 h.
   Telas salvas: `tela-entrada.png`, `tela-pedido.png` (e `tela-nao-admitido.png`).
3. **Transcrição:** manager-stt (`127.0.0.1:7778`, faster-whisper large-v3-turbo na GPU), em blocos de 5 min para ter
   marca de tempo. Sem diarização: numa GPU de 24 GB dividida com o qwen-llm (17 GB) e o STT (2,3 GB) não sobra espaço, e o
   pyannote exige token do Hugging Face e mais VRAM. Quem falou vem das **legendas do Meet** (nome do falante), com
   transcrição do Whisper, que é mais fiel. Se o STT estiver parado (modo jogo), a reunião fica `pendente-stt` e é
   processada no `retomar` ou no laço da agenda.
4. **Resumo:** `claude -p --model sonnet` sem ferramentas nem MCP é o primeiro motor. Reservas:
   **qwen-llm** local (porta 7801, só se já estiver ligado) e **Ollama** `qwen3:30b-a3b-instruct` (só se o qwen-llm
   estiver desligado, para não estourar a VRAM). Por que o Claude primeiro: é o mais fiel em transcrição longa em
   português, tem contexto de 200k (o local tem 32k, cerca de 1h30 de fala), não usa GPU, e no teste não inventou dono
   nem prazo. O ponto fraco é depender da assinatura ("can't use your Claude subscription"): nesse caso os locais
   assumem. No teste, o qwen-llm fez um resumo equivalente em 41 s, contra 5 s do Claude.
   O prompt proíbe inventar e só atribui fala com legenda ou autoidentificação ("eu, Marco…").
5. **Entrega:** `POST 127.0.0.1:18091/api/send` só para o grupo configurado (`config.json` → `grupo_resposta`).
   Há um `assert` no código (tem de ser um JID de grupo `...@g.us`). Arquivos em `<manager>/workspace/reunioes/<AAAA-MM-DD-HHMM>-<titulo>/`: `audio.ogg`,
   `transcricao.md`, `legendas.json`, `resumo.md`, `meta.json` (status: entrando → aguardando → gravando → gravado →
   resumido → entregue; ou sem-login / nao-admitido / pendente-stt / silencio).

## Gatilho automático (agenda)

Serviço `reuniao-bot-agenda.service` (usuário), **desligado por padrão**. Ligar: `systemctl --user enable --now reuniao-bot-agenda`.
A cada minuto ele lê os calendários de `config.json` → `calendarios` (o parser é o `agenda.mjs` da raiz do manager, com
recorrências), pega eventos com link `meet.google.com` e dispara `bot.py entrar` numa unidade `systemd-run`
(`reuniao-bot-<hash>`) 2 min antes do início. Cada evento é disparado uma vez (`state/lancados.json`). Pula eventos
com `[sem bot]` ou `#semBot` no título, eventos de dia inteiro e, no modo jogo, tudo.

Calendários (caminhos relativos à raiz do manager ou absolutos; arquivos que não existem são ignorados, então basta
criar o arquivo para ligar). Cada arquivo contém uma URL secreta iCal (`chmod 600`):
- `state/agenda.ics-url`: Google Agenda → Configurações → (agenda) → "Integrar agenda" → **"Endereço secreto no
  formato iCal"**. Em contas Google Workspace, se o endereço secreto estiver bloqueado, o administrador libera em
  admin.google.com → Apps → Agenda → Compartilhamento externo.
- Alternativa sem expor a agenda inteira: convide a conta do bot nas reuniões que quer resumidas e use o endereço
  secreto iCal da agenda da própria conta do bot. Como convidado da mesma organização, o bot costuma entrar sem pedir.

## Modo jogo

Pensado para liberar a GPU. Ligar: `reuniao-bot parar` (sai das reuniões, para a agenda e cria `state/pausado`).
Desligar: `reuniao-bot retomar` (espera o STT e processa os pendentes). O bot também não dispara se existir
`<manager>/state/modo-jogo` ou se o CS2 estiver aberto.

## Teste sem reunião real (`reuniao-bot teste`)

O teste gera um diálogo sintético (TTS do Google Tradutor, com texto fictício; uma voz com o tom mudado), toca no
**Chrome do bot** (mesmo perfil, mesmo isolamento), grava, transcreve, resume e entrega. Ele falha se o áudio sair
do sink do bot, se o Chrome abrir alguma captura fora da fonte muda ou se o padrão do PC mudar.
Resultado esperado: tudo isolado (0 correções do vigia), transcrição com os números certos do diálogo
(320 contratos, dia 20, 50/dia, R$ 1.200) e resumo entregue ao grupo de resposta, em `workspace/reunioes/<data>-teste-bot`.

## O que ainda não foi testado

A entrada numa sala de verdade (seletores do Meet, admissão, legendas, saída automática) depende do login do bot. Depois do login:
1. `reuniao-bot teste-meet`: tem de dizer `logado: True`.
2. Na conta do bot ou na sua, criar uma sala vazia em meet.google.com → "Criar uma reunião para depois", e rodar
   `reuniao-bot entrar <link> --titulo "teste sala vazia"`. Esperado: entra ou pede para entrar e sai sozinho depois
   de 15 min vazia (ou `systemctl --user stop reuniao-bot-manual-…`). Para testar o áudio, entrar na sala pelo celular e falar.
3. Se o Meet recusar o navegador headless, use `--visivel` (janela no PC) ou instale o `xvfb` (um pacote apt) e rode
   com `xvfb-run`.

Pendências de decisão: avisar os participantes de que há gravação (mensagem no chat do Meet) **não** é automático,
porque seria mandar algo a terceiros. As legendas do Meet saem no idioma configurado
na conta do bot, então convém deixar o Meet do bot em português.
