#!/usr/bin/env python3
"""Bot de reunião do manager.

Uma conta Google própria (config.json → "conta"), num perfil de Chrome só dela, entra no Google Meet com
câmera e microfone desligados, grava só o áudio da reunião (sink PulseAudio nulo próprio), transcreve no manager-stt
e manda o resumo ao grupo de WhatsApp configurado (config.json → "grupo_resposta"). Veja README.md.

Uso: reuniao-bot login | entrar <link> [--titulo T] | processar <pasta> | pendentes | agenda [--uma-vez] |
     proximas | teste [--meet] | parar | status
"""
import argparse, datetime as dt, json, os, re, signal, subprocess, sys, time, unicodedata, urllib.request, urllib.parse, hashlib, shutil
from pathlib import Path

H = Path.home()
BASE = Path(__file__).resolve().parent
MGR = Path(os.environ.get("MANAGER_DIR") or BASE.parent)   # raiz do manager (padrão: pasta acima deste script)
PERFIL = BASE / "perfil"                       # perfil de Chrome só do bot (nunca o Chrome pessoal)
CFG_FILE = BASE / "config.json"
STATE = BASE / "state"
REUNIOES = MGR / "workspace/reunioes"
PAUSA = STATE / "pausado"                      # existe → agenda não dispara (modo jogo)
LANCADOS = STATE / "lancados.json"
BRIDGE = os.environ.get("WHATSAPP_BRIDGE", "http://127.0.0.1:18091")
STT = os.environ.get("MANAGER_STT", "http://127.0.0.1:7778")
CHROME = os.environ.get("REUNIAO_BOT_CHROME", "/usr/bin/google-chrome")
CHROME_ARGS_COMUNS = ["--password-store=basic", "--no-first-run", "--no-default-browser-check", "--lang=pt-BR"]
MUDO = "reuniao_bot_mudo"                      # sink nulo cujo monitor é uma fonte muda (o "microfone" do bot)

CFG_PADRAO = {
    "conta": "",                 # e-mail da conta Google do bot (só informativo; o login é manual)
    "grupo_resposta": "",        # JID do grupo de WhatsApp que recebe os resumos (ex.: 123456789-000000@g.us)
    "calendarios": ["state/agenda.ics-url"],  # arquivos com a URL secreta .ics; relativos à raiz do manager ou absolutos
    "antecedencia_min": 2,
    "so_tipos": ["trabalho", "universidade", "pessoal"],
    "pular_titulo_com": ["[sem bot]", "#semBot"],
    "espera_admissao_min": 15,
    "sozinho_sair_min": 2,
    "vazia_sair_min": 15,
    "max_horas": 4,
    "headless": True,
    "legendas": True,
    "motores_resumo": ["claude", "qwen-llm", "ollama"],
    "claude_modelo": "sonnet",
    "ollama_modelo": "qwen3:30b-a3b-instruct-2507-q4_K_M",
    "enviar_whatsapp": True,
}


def cfg():
    c = dict(CFG_PADRAO)
    if CFG_FILE.exists():
        c.update(json.loads(CFG_FILE.read_text()))
    return c


def log(*a):
    print(dt.datetime.now().strftime("%H:%M:%S"), *a, flush=True)


def sh(*cmd, check=False, **kw):
    r = subprocess.run(cmd, capture_output=True, text=True, **kw)
    if check and r.returncode:
        raise RuntimeError(f"{cmd[0]} falhou: {r.stderr.strip()[:400]}")
    return r


def slug(s, n=40):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    s = re.sub(r"[^A-Za-z0-9]+", "-", s).strip("-").lower()
    return (s[:n].rstrip("-")) or "reuniao"


def jogando():
    """Modo jogo ligado (flag da skill modo-jogo) ou CS2 aberto → o bot não entra em reunião nenhuma."""
    return (MGR / "state/modo-jogo").exists() or sh("pgrep", "-f", "linuxsteamrt64/cs2").returncode == 0


# ---------------------------------------------------------------- áudio isolado (PulseAudio) ------------------------
class Audio:
    """Cria um sink nulo só desta reunião + o sink mudo do 'microfone'. Nada toca na saída/entrada padrão do PC."""

    def __init__(self, nome):
        self.sink = nome
        self.mods = []
        self.movidos = 0
        self.padrao = (sh("pactl", "get-default-sink").stdout.strip(), sh("pactl", "get-default-source").stdout.strip())

    def _carrega(self, nome, desc):
        nomes = [s["name"] for s in json.loads(sh("pactl", "-f", "json", "list", "short", "sinks").stdout or "[]")]
        if nome in nomes:
            return
        r = sh("pactl", "load-module", "module-null-sink", f"sink_name={nome}", f"sink_properties=device.description={desc}", check=True)
        if nome != MUDO:  # o sink mudo fica carregado (é silencioso e compartilhado); o da reunião sai no fim
            self.mods.append(r.stdout.strip())

    def __enter__(self):
        self._carrega(self.sink, "ReuniaoBot-" + self.sink)
        self._carrega(MUDO, "ReuniaoBot-mic-mudo")
        self.restaura_padrao()
        self.vigia_continuo()
        return self

    def restaura_padrao(self):
        # module-switch-on-connect poderia mudar o padrão para o sink novo; garantimos que o PC fica como estava.
        ds, dsrc = self.padrao
        if ds and sh("pactl", "get-default-sink").stdout.strip() != ds:
            sh("pactl", "set-default-sink", ds); log("aviso: padrão de saída restaurado para", ds)
        if dsrc and sh("pactl", "get-default-source").stdout.strip() != dsrc:
            sh("pactl", "set-default-source", dsrc); log("aviso: padrão de entrada restaurado para", dsrc)

    def env(self):
        # PULSE_PROP dá ao Chrome do bot uma chave própria no module-stream-restore: mover os streams dele nunca
        # altera a rota salva do "Google Chrome" pessoal do usuário.
        return {"PULSE_SINK": self.sink, "PULSE_SOURCE": MUDO + ".monitor",
                "PULSE_PROP": "application.name=ReuniaoBot application.id=manager.reuniao-bot"}

    def vigia_continuo(self):
        """Thread: a cada stream novo no PulseAudio (pactl subscribe) confere na hora se é do Chrome do bot e o move."""
        import threading

        def laco():
            p = subprocess.Popen(["pactl", "subscribe"], stdout=subprocess.PIPE, text=True, env={**os.environ, "LC_ALL": "C"},
                                 preexec_fn=_morre_com_o_pai)
            self._sub = p
            for linha in p.stdout:
                if "'new' on sink-input" in linha or "'new' on source-output" in linha or "'change' on server" in linha:
                    try:
                        self.vigia(pids_do_perfil(PERFIL))
                    except Exception as e:
                        log("vigia:", e)
        threading.Thread(target=laco, daemon=True).start()

    def vigia(self, pids):
        """Garante que streams do Chrome do bot só saem no sink do bot e só 'ouvem' a fonte muda."""
        pids = {str(p) for p in pids}
        for si in streams("sink-inputs"):
            if si["pid"] in pids and si["alvo"] != self.sink:
                self.movidos += 1; sh("pactl", "move-sink-input", si["index"], self.sink); log("vigia: saída do Chrome movida de", si["alvo"], "para", self.sink)
        for so in streams("source-outputs"):
            if so["pid"] in pids and so["alvo"] != MUDO + ".monitor":
                self.movidos += 1; sh("pactl", "move-source-output", so["index"], MUDO + ".monitor"); log("vigia: captura do Chrome movida de", so["alvo"], "para a fonte muda")
        self.restaura_padrao()

    def __exit__(self, *a):
        if getattr(self, "_sub", None):
            self._sub.terminate()
        for m in reversed(self.mods):
            sh("pactl", "unload-module", m)
        self.restaura_padrao()


def streams(tipo):
    """Lista sink-inputs/source-outputs como [{index, alvo (nome do sink/source), pid, app}] lendo o texto do pactl."""
    env = {**os.environ, "LC_ALL": "C"}
    nomes = {}
    for linha in sh("pactl", "list", "short", "sinks" if tipo == "sink-inputs" else "sources", env=env).stdout.splitlines():
        c = linha.split("\t")
        if len(c) > 1:
            nomes[c[0]] = c[1]
    out, cur = [], None
    for linha in sh("pactl", "list", tipo, env=env).stdout.splitlines():
        m = re.match(r"^(Sink Input|Source Output) #(\d+)", linha)
        if m:
            cur = {"index": m.group(2), "alvo": "", "pid": "", "app": ""}; out.append(cur); continue
        if cur is None:
            continue
        l = linha.strip()
        if l.startswith(("Sink:", "Source:")):
            cur["alvo"] = nomes.get(l.split(":", 1)[1].strip(), l.split(":", 1)[1].strip())
        elif l.startswith("application.process.id"):
            cur["pid"] = l.split("=", 1)[1].strip().strip('"')
        elif l.startswith("application.name"):
            cur["app"] = l.split("=", 1)[1].strip().strip('"')
    return out


def _morre_com_o_pai():
    import ctypes
    ctypes.CDLL("libc.so.6").prctl(1, signal.SIGINT)  # PR_SET_PDEATHSIG: se o bot cair, o ffmpeg fecha o arquivo e sai


def gravar(sink, arquivo):
    """ffmpeg lendo SÓ o monitor do sink do bot (nunca o microfone nem a saída do PC)."""
    return subprocess.Popen(["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-f", "pulse", "-i", f"{sink}.monitor",
                             "-ac", "1", "-ar", "16000", "-c:a", "libopus", "-b:a", "24k", str(arquivo)],
                            preexec_fn=_morre_com_o_pai)


def parar_gravacao(p):
    if p and p.poll() is None:
        p.send_signal(signal.SIGINT)
        try:
            p.wait(20)
        except subprocess.TimeoutExpired:
            p.kill()


def pids_do_perfil(perfil):
    import psutil
    raiz = [p for p in psutil.process_iter(["cmdline"]) if any(f"--user-data-dir={perfil}" in (a or "") for a in (p.info["cmdline"] or []))]
    out = set()
    for p in raiz:
        out.add(p.pid)
        try:
            out.update(c.pid for c in p.children(recursive=True))
        except psutil.Error:
            pass
    return out


# ---------------------------------------------------------------- Meet (Playwright) -----------------------------------
JS_ESTADO = r"""() => {
  const q = (s) => [...document.querySelectorAll(s)];
  const txt = document.body ? document.body.innerText : "";
  const btn = (re) => q('button,[role=button]').find(b => re.test((b.getAttribute('aria-label')||'') + ' ' + (b.innerText||'')));
  const naChamada = !!btn(/sair da chamada|leave call|sair da reunião/i);
  const ids = new Set(q('[data-participant-id]').map(e => e.getAttribute('data-participant-id')));
  let badge = 0;
  for (const b of q('button,[role=button],div[aria-label]')) {
    const l = b.getAttribute('aria-label') || '';
    const m = l.match(/(mostrar todos|show everyone|participantes|people|pessoas)[^0-9]*\((\d+)\)/i) || l.match(/(\d+)\s*(participantes|participants|pessoas)/i);
    if (m) badge = Math.max(badge, +(m[2] && /^\d+$/.test(m[2]) ? m[2] : m[1]));
  }
  return {
    naChamada, participantes: Math.max(ids.size, badge),
    sozinho: /você é a única pessoa|you're the only one here|ninguém mais está aqui|no one else is here/i.test(txt),
    terminou: /você saiu da reunião|you left the meeting|a chamada terminou|the call has ended|reunião terminou|meeting has ended|você foi removid|you've been removed|retornar à tela inicial|return to home screen/i.test(txt),
    negado: /solicitação.*(negada|recusada)|request to join was denied|não é possível participar|you can't join this (call|video call)|ninguém respondeu|no one responded/i.test(txt),
    aguardando: /aguardando.*(participar|aprova)|pedindo para participar|asking to be let in|someone will let you in|alguém vai permitir/i.test(txt),
    login: /fazer login|sign in/i.test(txt) && !naChamada && !!document.querySelector('a[href*="accounts.google.com/ServiceLogin"],a[href*="accounts.google.com/signin"]'),
  };
}"""

JS_LEGENDAS = r"""() => {
  const reg = document.querySelector('[role=region][aria-label*="egenda" i],[role=region][aria-label*="aption" i]');
  if (!reg) return [];
  window.__rbN = window.__rbN || 0;
  const out = [];
  for (const el of reg.querySelectorAll(':scope > div > div, :scope > div')) {
    const linhas = (el.innerText || '').split('\n').map(s => s.trim()).filter(Boolean);
    if (linhas.length < 2 || linhas[0].length > 60) continue;
    if (!el.dataset.rb) el.dataset.rb = String(++window.__rbN);
    const img = el.querySelector('img[alt]');
    out.push({id: el.dataset.rb, quem: (img && img.alt) || linhas[0], texto: linhas.slice(1).join(' ')});
  }
  return out;
}"""


def clicar(page, padrao, timeout=0):
    """Clica o primeiro botão cujo aria-label/texto bate com o regex (pt e en)."""
    loc = page.locator("button, [role=button]").filter(has_text=re.compile(padrao, re.I))
    loc2 = page.locator(f"button[aria-label], [role=button][aria-label]")
    fim = time.time() + timeout
    while True:
        for l in (loc,):
            if l.count():
                try:
                    l.first.click(timeout=3000); return True
                except Exception:
                    pass
        for i in range(loc2.count()):
            el = loc2.nth(i)
            try:
                if re.search(padrao, el.get_attribute("aria-label") or "", re.I) and el.is_visible():
                    el.click(timeout=3000); return True
            except Exception:
                pass
        if time.time() >= fim:
            return False
        time.sleep(1)


def abrir_contexto(pw, audio_env, headless):
    # O env vai explícito: o Chrome herda o ambiente do driver do Playwright, que nasce no sync_playwright() — antes
    # daqui. Sem isso o PULSE_SINK não chega e o áudio nasceria na saída do PC (achado no teste de 15/11/2026).
    env = {**os.environ, **audio_env}
    PERFIL.mkdir(exist_ok=True)
    args = CHROME_ARGS_COMUNS + ["--disable-blink-features=AutomationControlled", "--autoplay-policy=no-user-gesture-required",
                                 "--window-size=1280,800"]
    if headless:
        args.append("--headless=new")
    ctx = pw.chromium.launch_persistent_context(
        str(PERFIL), channel="chrome", headless=headless, args=args, locale="pt-BR", viewport={"width": 1280, "height": 800}, env=env,
        ignore_default_args=["--enable-automation", "--mute-audio"],
        # Nenhuma permissão de câmera/microfone: o Meet entra sem dispositivos. A fonte muda é a 2ª barreira.
        permissions=[],
        user_agent=None if not headless else
        f"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{chrome_versao()} Safari/537.36")
    return ctx


def chrome_versao():
    m = re.search(r"([\d.]+)", sh(CHROME, "--version").stdout)
    return m.group(1) if m else "138.0.0.0"


def entrar(link, titulo=None, fim_previsto=None, headless=None, processar_depois=True, convidados=None):
    from playwright.sync_api import sync_playwright
    c = cfg()
    if not re.match(r"^https://meet\.google\.com/[a-z0-9-]+", link or "", re.I):
        sys.exit("link inválido: só Google Meet (https://meet.google.com/xxx-xxxx-xxx)")
    if headless is None:
        headless = c["headless"]
    agora = dt.datetime.now()
    codigo = link.rstrip("/").split("/")[-1].split("?")[0]
    pasta = REUNIOES / f"{agora:%Y-%m-%d-%H%M}-{slug(titulo or codigo)}"
    pasta.mkdir(parents=True, exist_ok=True)
    meta = {"link": link, "titulo": titulo or f"Meet {codigo}", "pedido_em": agora.isoformat(timespec="seconds"),
            "conta": c["conta"], "convidados": convidados or [], "status": "entrando"}
    salvar_meta(pasta, meta)
    log("pasta:", pasta)

    parar = {"v": False}
    signal.signal(signal.SIGTERM, lambda *a: parar.update(v=True))
    signal.signal(signal.SIGINT, lambda *a: parar.update(v=True))

    sink = "reuniao_bot_" + hashlib.sha1(str(pasta).encode()).hexdigest()[:6]
    rec = None
    legendas = {}
    with Audio(sink) as audio, sync_playwright() as pw:
        ctx = abrir_contexto(pw, audio.env(), headless)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        try:
            page.goto(link, wait_until="domcontentloaded", timeout=60000)
            time.sleep(6)
            page.screenshot(path=str(pasta / "tela-entrada.png"))
            est = page.evaluate(JS_ESTADO)
            if est["login"] or "accounts.google.com" in page.url:
                meta["status"] = "sem-login"; salvar_meta(pasta, meta)
                avisar(f"⚠️ Bot de reunião: a conta {c['conta']} não está logada no perfil do bot. Rode `reuniao-bot login` no PC.")
                return pasta
            # diálogos de "sem câmera/microfone", "entendi" etc.
            clicar(page, r"continuar sem (microfone|câmera)|continue without (microphone|camera)|dispensar|dismiss|entendi|got it", timeout=4)
            # se por algum motivo o mic/câmera estiverem ligados, desliga
            clicar(page, r"^(desativar|desligar) (o )?microfone|turn off microphone")
            clicar(page, r"^(desativar|desligar) (a )?câmera|turn off camera")
            ok = clicar(page, r"pedir para participar|ask to join|participar agora|join now|participar$|^join$", timeout=20)
            page.screenshot(path=str(pasta / "tela-pedido.png"))
            if not ok:
                meta["status"] = "sem-botao-participar"; salvar_meta(pasta, meta)
                avisar(f"⚠️ Bot de reunião não achou o botão de participar em {link}. Print em {pasta}/tela-pedido.png")
                return pasta
            log("pediu para participar")
            meta["status"] = "aguardando"; salvar_meta(pasta, meta)
            limite = time.time() + c["espera_admissao_min"] * 60
            while not parar["v"]:
                est = page.evaluate(JS_ESTADO)
                if est["naChamada"]:
                    break
                if est["negado"] or time.time() > limite:
                    meta["status"] = "nao-admitido"; salvar_meta(pasta, meta)
                    page.screenshot(path=str(pasta / "tela-nao-admitido.png"))
                    avisar(f"Bot de reunião não foi admitido em \"{meta['titulo']}\" ({link}).")
                    return pasta
                time.sleep(3)
            if parar["v"]:
                meta["status"] = "cancelado"; salvar_meta(pasta, meta); return pasta

            log("na chamada; gravando")
            rec = gravar(sink, pasta / "audio.ogg")
            meta.update(status="gravando", inicio=dt.datetime.now().isoformat(timespec="seconds")); salvar_meta(pasta, meta)
            time.sleep(3)
            clicar(page, r"^(dispensar|dismiss|entendi|got it|ok)$", timeout=2)
            if c["legendas"]:
                if not clicar(page, r"ativar legendas|turn on captions|legendas \(c\)|captions \(c\)"):
                    page.keyboard.press("c")
            t0, viu_gente, sozinho_desde, fora = time.time(), False, None, 0
            max_fim = t0 + c["max_horas"] * 3600
            if fim_previsto:
                max_fim = min(max_fim, fim_previsto / 1000 + 3600)  # até 1 h além do fim marcado na agenda
            ultimo_vigia = 0
            while not parar["v"]:
                agora_s = time.time()
                if agora_s - ultimo_vigia > 5:
                    audio.vigia(pids_do_perfil(PERFIL)); ultimo_vigia = agora_s
                try:
                    est = page.evaluate(JS_ESTADO)
                    for l in page.evaluate(JS_LEGENDAS) if c["legendas"] else []:
                        cur = legendas.get(l["id"])
                        if not cur:
                            legendas[l["id"]] = {"t": round(agora_s - t0), "quem": l["quem"], "texto": l["texto"]}
                        elif len(l["texto"]) >= len(cur["texto"]):
                            cur["texto"] = l["texto"]
                except Exception as e:  # página navegou/fechou
                    log("página:", e); est = {"naChamada": False, "terminou": True, "participantes": 0, "sozinho": False}
                fora = 0 if est["naChamada"] else fora + 1
                if est["terminou"] or fora >= 3:
                    log("reunião terminou / bot saiu"); break
                outros = est["participantes"] - 1
                if outros >= 1 and not est["sozinho"]:
                    viu_gente, sozinho_desde = True, None
                else:
                    sozinho_desde = sozinho_desde or agora_s
                    lim = c["sozinho_sair_min"] if viu_gente else c["vazia_sair_min"]
                    if agora_s - sozinho_desde > lim * 60:
                        log("ficou só o bot na sala; saindo"); break
                if agora_s > max_fim:
                    log("tempo máximo atingido; saindo"); break
                if int(agora_s - t0) % 60 < 2:
                    (pasta / "legendas.json").write_text(json.dumps(list(legendas.values()), ensure_ascii=False, indent=1))
                time.sleep(2)
            clicar(page, r"sair da chamada|leave call")
            time.sleep(2)
        finally:
            parar_gravacao(rec)
            (pasta / "legendas.json").write_text(json.dumps(list(legendas.values()), ensure_ascii=False, indent=1))
            try:
                ctx.close()
            except Exception:
                pass
    meta.update(status="gravado", fim=dt.datetime.now().isoformat(timespec="seconds")); salvar_meta(pasta, meta)
    if processar_depois:
        processar(pasta)
    return pasta


def salvar_meta(pasta, meta):
    (pasta / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1))


# ---------------------------------------------------------------- transcrição -----------------------------------------
def stt_ok():
    try:
        return json.loads(urllib.request.urlopen(STT + "/health", timeout=5).read()).get("ok")
    except Exception:
        return False


def duracao(arq):
    r = sh("ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(arq))
    try:
        return float(r.stdout.strip())
    except ValueError:
        return 0.0


def transcrever(pasta, bloco_s=300):
    """Corta em blocos de 5 min (dá a marca de tempo) e manda cada um ao manager-stt."""
    audio = pasta / "audio.ogg"
    partes = pasta / "partes"
    shutil.rmtree(partes, ignore_errors=True); partes.mkdir()
    sh("ffmpeg", "-nostdin", "-loglevel", "error", "-i", str(audio), "-f", "segment", "-segment_time", str(bloco_s),
       "-c", "copy", str(partes / "p%03d.ogg"), check=True)
    blocos = []
    for i, p in enumerate(sorted(partes.glob("p*.ogg"))):
        req = urllib.request.Request(STT + "/transcribe", p.read_bytes())
        r = json.loads(urllib.request.urlopen(req, timeout=900).read())
        blocos.append({"t": i * bloco_s, "texto": (r.get("text") or "").strip()})
        log(f"bloco {i}: {len(blocos[-1]['texto'])} caracteres")
    shutil.rmtree(partes, ignore_errors=True)
    return blocos


def mmss(s):
    s = int(s); return f"{s // 3600:02d}:{s % 3600 // 60:02d}:{s % 60:02d}" if s >= 3600 else f"{s // 60:02d}:{s % 60:02d}"


# ---------------------------------------------------------------- resumo ----------------------------------------------
PROMPT = """Você resume uma reunião para o usuário deste assistente (o dono da conta que recebe o resumo).
Use SÓ o que está na transcrição abaixo. Não invente nomes, números, prazos ou decisões. Se algo não foi dito, escreva
"não citado". A transcrição automática pode ter erros: em caso de dúvida, marque "(trecho incerto)".

Quem disse o quê: a transcrição do áudio NÃO identifica falantes. Atribua uma fala a alguém só se (a) as LEGENDAS do Meet
(com nome do falante) mostrarem isso, ou (b) a própria fala deixar claro (ex.: "eu, Marco, fico com isso"). Nunca adivinhe.

Responda em português, em texto puro para WhatsApp (negrito com *asteriscos*, listas com "•"), neste formato:
*Resumo* — 2 a 4 linhas.
*Decisões* — uma por linha (quem decidiu, se der).
*Tarefas* — "• tarefa — dono: X — prazo: Y" (use "não citado" quando faltar).
*Números citados* — valores, quantidades, datas e percentuais, com o contexto e [mm:ss] quando der.
*Pontos em aberto* — dúvidas e pendências sem dono.
Se uma seção não tiver nada, escreva "—". No máximo ~30 linhas no total.
"""


def montar_entrada(pasta, blocos, meta):
    leg = json.loads((pasta / "legendas.json").read_text()) if (pasta / "legendas.json").exists() else []
    partes = [f"Reunião: {meta.get('titulo')}", f"Início: {meta.get('inicio') or meta.get('pedido_em')}"]
    if meta.get("convidados"):
        partes.append("Convidados na agenda: " + ", ".join(meta["convidados"]))
    partes.append("\n=== TRANSCRIÇÃO DO ÁUDIO (blocos de 5 min, sem falantes) ===")
    partes += [f"[{mmss(b['t'])}] {b['texto'] or '(silêncio)'}" for b in blocos]
    if leg:
        partes.append("\n=== LEGENDAS DO MEET (com falante; automáticas, podem ter erros) ===")
        partes += [f"[{mmss(l['t'])}] {l['quem']}: {l['texto']}" for l in leg if l.get("texto")]
    return "\n".join(partes)


def resumo_claude(entrada, modelo):
    claude = shutil.which("claude") or str(H / ".local/bin/claude")
    r = subprocess.run([claude, "-p", "--model", modelo, "--strict-mcp-config", "--tools", "", "--setting-sources", "",
                        "--output-format", "text"], input=PROMPT + "\n\n" + entrada, capture_output=True, text=True,
                       timeout=600, cwd=str(BASE))
    out = r.stdout.strip()
    if r.returncode or not out or "can't use your Claude subscription" in out:
        raise RuntimeError((r.stderr or out)[:300])
    return out


def resumo_openai(url, modelo, entrada, extra=None):
    body = {"model": modelo, "messages": [{"role": "system", "content": PROMPT}, {"role": "user", "content": entrada}],
            "temperature": 0.2, "stream": False, **(extra or {})}
    req = urllib.request.Request(url, json.dumps(body).encode(), {"content-type": "application/json"})
    r = json.loads(urllib.request.urlopen(req, timeout=900).read())
    txt = r["choices"][0]["message"]["content"] if "choices" in r else r["message"]["content"]
    return re.sub(r"<think>.*?</think>", "", txt, flags=re.S).strip()


def resumir(entrada):
    c = cfg()
    erros = []
    for motor in c["motores_resumo"]:
        try:
            if motor == "claude":
                return motor, resumo_claude(entrada, c["claude_modelo"])
            if motor == "qwen-llm" and sh("systemctl", "--user", "is-active", "qwen-llm").stdout.strip() == "active":
                return motor, resumo_openai("http://127.0.0.1:7801/v1/chat/completions", "qwen", entrada)
            if motor == "ollama" and sh("systemctl", "--user", "is-active", "qwen-llm").stdout.strip() != "active":
                return motor, resumo_openai("http://127.0.0.1:11434/api/chat", c["ollama_modelo"], entrada,
                                            {"options": {"num_ctx": 32768, "temperature": 0.2}, "keep_alive": "2m"})
        except Exception as e:
            erros.append(f"{motor}: {e}"); log("resumo falhou em", motor, e)
    raise RuntimeError("nenhum motor de resumo funcionou: " + " | ".join(erros))


def processar(pasta, entregar=True):
    pasta = Path(pasta)
    meta = json.loads((pasta / "meta.json").read_text())
    if not (pasta / "audio.ogg").exists() or duracao(pasta / "audio.ogg") < 5:
        meta["status"] = "sem-audio"; salvar_meta(pasta, meta); log("sem áudio para processar"); return
    if not stt_ok():
        meta["status"] = "pendente-stt"; salvar_meta(pasta, meta)
        log("manager-stt parado (modo jogo?): ficou pendente; rode `reuniao-bot pendentes` depois"); return
    meta["duracao_s"] = round(duracao(pasta / "audio.ogg"))
    blocos = transcrever(pasta)
    tx = [f"# Transcrição — {meta['titulo']}", f"{meta.get('inicio') or meta.get('pedido_em')} · {mmss(meta['duracao_s'])} · manager-stt (Whisper large-v3-turbo), sem identificação de falantes", ""]
    tx += [f"**[{mmss(b['t'])}]** {b['texto']}\n" for b in blocos]
    (pasta / "transcricao.md").write_text("\n".join(tx))
    if not any(b["texto"] for b in blocos):
        meta["status"] = "silencio"; salvar_meta(pasta, meta); log("transcrição vazia"); return
    entrada = montar_entrada(pasta, blocos, meta)
    motor, texto = resumir(entrada)
    cab = f"🎙️ *{meta['titulo']}* — {meta.get('inicio', meta['pedido_em'])[:16].replace('T', ' ')} · {mmss(meta['duracao_s'])}"
    final = f"{cab}\n\n{texto}\n\n_Arquivos: {pasta}_"
    (pasta / "resumo.md").write_text(final + f"\n\n<!-- motor: {motor} -->\n")
    meta.update(status="resumido", motor_resumo=motor); salvar_meta(pasta, meta)
    log("resumo pronto via", motor)
    if cfg()["enviar_whatsapp"] and entregar:
        avisar(final)
        meta["status"] = "entregue"; salvar_meta(pasta, meta)


def avisar(texto):
    """Só para o grupo de resposta configurado (mensagem ao próprio usuário). Nunca a terceiros."""
    grupo = cfg()["grupo_resposta"]
    assert re.fullmatch(r"\d+(-\d+)?@g\.us", grupo or ""), "configure grupo_resposta (JID de um grupo seu, ...@g.us) em config.json"
    req = urllib.request.Request(BRIDGE + "/api/send", json.dumps({"recipient": grupo, "message": texto}).encode(),
                                 {"content-type": "application/json"})
    try:
        r = json.loads(urllib.request.urlopen(req, timeout=60).read() or b"{}")
        log("WhatsApp:", r)
    except Exception as e:
        log("falha ao mandar ao WhatsApp:", e)


def pendentes():
    for m in sorted(REUNIOES.glob("*/meta.json")):
        st = json.loads(m.read_text()).get("status")
        velho = time.time() - m.stat().st_mtime > 1800  # "gravado" recente = o próprio bot ainda vai processar
        if st == "pendente-stt" or (st == "gravado" and velho):
            log("processando pendente", m.parent.name)
            try:
                processar(m.parent)
            except Exception as e:
                log("falhou:", e)


# ---------------------------------------------------------------- agenda ----------------------------------------------
def eventos(dias=1):
    """Lê os ICS configurados com o parser do manager (agenda.mjs) e devolve só os que têm link do Meet."""
    out, vistos = [], set()
    for f in cfg()["calendarios"]:
        f = os.path.expanduser(f)
        if not os.path.isabs(f):
            f = str(MGR / f)
        if not os.path.exists(f):
            continue
        js = ("import {agenda} from '%s'; const ev = await agenda(%s, {desde: Date.now() - 3*3600e3, dias: %d});"
              "console.log(JSON.stringify(ev));") % (MGR / "agenda.mjs", json.dumps(f), dias)
        r = sh("node", "--input-type=module", "-e", js, timeout=60)
        if r.returncode:
            log("agenda falhou em", f, r.stderr[:200]); continue
        for e in json.loads(r.stdout or "[]"):
            if "meet.google.com" in (e.get("meet") or "") and e["id"] not in vistos:
                vistos.add(e["id"]); out.append(e)
    return sorted(out, key=lambda e: e["inicio"])


def lancados():
    return json.loads(LANCADOS.read_text()) if LANCADOS.exists() else {}


def disparar(e):
    unit = "reuniao-bot-" + hashlib.sha1(e["id"].encode()).hexdigest()[:10]
    cmd = ["systemd-run", "--user", f"--unit={unit}", "--collect", "-p", "KillSignal=SIGTERM", "-p", "TimeoutStopSec=60",
           "-E", "PYTHONUNBUFFERED=1", sys.executable, str(BASE / "bot.py"), "entrar", e["meet"], "--titulo", e["titulo"], "--fim-previsto", str(e["fim"]),
           "--convidados", json.dumps(e.get("convidados", []), ensure_ascii=False)]
    r = sh(*cmd)
    log("disparado", unit, e["titulo"], r.stderr.strip()[:200])


def agenda_loop(uma_vez=False):
    STATE.mkdir(exist_ok=True)
    while True:
        c = cfg()
        try:
            if PAUSA.exists() or jogando():
                log("pausado (modo jogo ou arquivo state/pausado)")
            else:
                agora = time.time() * 1000
                ja = lancados()
                for e in eventos():
                    if e["diaInteiro"] or e["tipo"] not in c["so_tipos"] or e["id"] in ja:
                        continue
                    if any(k.lower() in e["titulo"].lower() for k in c["pular_titulo_com"]):
                        continue
                    if e["inicio"] - c["antecedencia_min"] * 60e3 <= agora < e["fim"] - 5 * 60e3:
                        disparar(e); ja[e["id"]] = int(agora)
                LANCADOS.write_text(json.dumps({k: v for k, v in ja.items() if v > agora - 7 * 86400e3}, indent=1))
                pendentes()
        except Exception as ex:
            log("agenda:", ex)
        if uma_vez:
            return
        time.sleep(60)


# ---------------------------------------------------------------- login / parar / status -----------------------------
def login():
    PERFIL.mkdir(exist_ok=True)
    cmd = [CHROME, f"--user-data-dir={PERFIL}", *CHROME_ARGS_COMUNS, "https://accounts.google.com/AddSession?Email=" + cfg()["conta"]]
    print("Abra na tela do PC (o usuário digita a senha; o manager não toca nela):\n  DISPLAY=:1 " + " ".join(cmd))
    print("Depois de logar, feche a janela. Teste: reuniao-bot teste --meet")


def parar_tudo():
    PAUSA.parent.mkdir(exist_ok=True); PAUSA.touch()
    sh("systemctl", "--user", "stop", "reuniao-bot-agenda.service")
    units = [l.split()[0] for l in sh("systemctl", "--user", "list-units", "--plain", "--no-legend", "reuniao-bot-*").stdout.splitlines() if l.strip()]
    for u in units:
        if u != "reuniao-bot-agenda.service":
            sh("systemctl", "--user", "stop", u); log("parado", u)
    log("bot pausado (state/pausado). Para voltar: reuniao-bot retomar")


def retomar():
    PAUSA.unlink(missing_ok=True)
    if sh("systemctl", "--user", "is-enabled", "reuniao-bot-agenda.service").stdout.strip() == "enabled":
        sh("systemctl", "--user", "start", "reuniao-bot-agenda.service")
    for _ in range(24):  # o manager-stt costuma ser religado no mesmo passo e leva ~30 s para carregar o modelo
        if stt_ok():
            break
        time.sleep(5)
    pendentes()
    log("bot retomado")


def status():
    print("perfil:", PERFIL, "(existe)" if PERFIL.exists() else "(não criado — rode login)")
    print("pausado:", PAUSA.exists(), "| jogando:", jogando(), "| manager-stt:", "ok" if stt_ok() else "parado")
    print(sh("systemctl", "--user", "list-units", "--all", "--plain", "--no-legend", "reuniao-bot*").stdout.strip() or "nenhuma unidade ativa")
    for m in sorted(REUNIOES.glob("*/meta.json"))[-5:]:
        print(" ", m.parent.name, json.loads(m.read_text()).get("status"))


# ---------------------------------------------------------------- teste -----------------------------------------------
FALAS = [
    ("a", "Bom dia, pessoal. Aqui é o Marco. Vamos alinhar a implantação do sistema novo na empresa Alfa."),
    ("b", "Bom dia. Aqui é a Ana. A gente tem trezentos e vinte contratos para validar até sexta-feira, dia vinte."),
    ("a", "Certo. Então fica decidido: o piloto começa segunda-feira, com cinquenta contratos por dia."),
    ("b", "Eu fico responsável por mandar a planilha de contratos até quarta-feira."),
    ("a", "Perfeito. E eu, Marco, mando a proposta de mil e duzentos reais por mês até amanhã."),
    ("b", "Só ficou em aberto quem vai treinar a equipe do balcão. Isso a gente vê depois."),
]


def tts(texto, saida, voz):
    q = urllib.parse.quote(texto)
    url = f"https://translate.google.com/translate_tts?ie=UTF-8&tl=pt-BR&client=tw-ob&q={q}"
    mp3 = saida.with_suffix(".mp3")
    mp3.write_bytes(urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=30).read())
    filtro = "asetrate=24000*0.82,aresample=24000,atempo=1.2" if voz == "b" else "anull"  # voz b mais grave
    sh("ffmpeg", "-loglevel", "error", "-y", "-i", str(mp3), "-af", filtro + ",apad=pad_dur=0.6", "-ar", "24000", "-ac", "1", str(saida), check=True)
    mp3.unlink()


def teste(meet=False, entregar=True):
    """Ponta a ponta sem reunião real: o Chrome do bot (mesmo perfil e mesmo isolamento de áudio) toca um diálogo
    sintético; o ffmpeg grava só o sink do bot; depois transcreve, resume e entrega ao grupo de resposta."""
    from playwright.sync_api import sync_playwright
    pasta = REUNIOES / f"{dt.datetime.now():%Y-%m-%d-%H%M}-teste-bot"
    pasta.mkdir(parents=True, exist_ok=True)
    tmp = pasta / "tts"; tmp.mkdir(exist_ok=True)
    lista = []
    for i, (voz, fala) in enumerate(FALAS):
        f = tmp / f"{i:02d}.wav"; tts(fala, f, voz); lista.append(f"file '{f}'")
    (tmp / "lista.txt").write_text("\n".join(lista))
    sh("ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(tmp / "lista.txt"), str(tmp / "dialogo.wav"), check=True)
    dur = duracao(tmp / "dialogo.wav")
    meta = {"link": "(teste local)", "titulo": "TESTE do bot de reunião (áudio sintético)", "pedido_em": dt.datetime.now().isoformat(timespec="seconds"),
            "status": "gravando", "inicio": dt.datetime.now().isoformat(timespec="seconds")}
    salvar_meta(pasta, meta)
    sink = "reuniao_bot_teste"
    padrao_antes = (sh("pactl", "get-default-sink").stdout.strip(), sh("pactl", "get-default-source").stdout.strip())
    with Audio(sink) as audio, sync_playwright() as pw:
        ctx = abrir_contexto(pw, audio.env(), True)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        rec = gravar(sink, pasta / "audio.ogg")
        time.sleep(1)
        page.goto(f"file://{tmp / 'dialogo.wav'}")
        vistos, capturas = [], []
        for _ in range(int(dur) + 2):
            pids = {str(p) for p in pids_do_perfil(PERFIL)}
            audio.vigia(pids)
            vistos += [si["alvo"] for si in streams("sink-inputs") if si["pid"] in pids]
            capturas += [so["alvo"] for so in streams("source-outputs") if so["pid"] in pids]
            time.sleep(1)
        parar_gravacao(rec)
        ctx.close()
    padrao_depois = (sh("pactl", "get-default-sink").stdout.strip(), sh("pactl", "get-default-source").stdout.strip())
    destinos = sorted(set(vistos))
    log("capturas (microfone) abertas pelo Chrome do bot:", sorted(set(capturas)) or "nenhuma")
    log("streams do Chrome do bot tocaram em:", destinos)
    log("correções do vigia (stream nascido fora do sink do bot):", audio.movidos)
    log("padrão do PC antes/depois:", padrao_antes, padrao_depois)
    assert destinos == [sink], f"áudio do Chrome saiu fora do sink do bot: {destinos}"
    assert padrao_antes == padrao_depois, "o padrão de áudio do PC mudou"
    assert set(capturas) <= {MUDO + ".monitor"}, f"Chrome do bot abriu captura fora da fonte muda: {capturas}"
    log(f"gravado {duracao(pasta / 'audio.ogg'):.1f}s de {dur:.1f}s do diálogo")
    shutil.rmtree(tmp)
    meta["status"] = "gravado"; salvar_meta(pasta, meta)
    processar(pasta, entregar=entregar)
    if meet:
        teste_meet()
    return pasta


def teste_meet():
    """Abre o Meet com o perfil do bot (sem entrar em sala nenhuma) só para ver se está logado e se o Meet aceita o
    navegador. Para testar uma sala vazia: logado, crie em meet.google.com/new e rode `reuniao-bot entrar <link>`."""
    from playwright.sync_api import sync_playwright
    pasta = REUNIOES / "_testes"; pasta.mkdir(parents=True, exist_ok=True)
    with Audio("reuniao_bot_teste") as audio, sync_playwright() as pw:
        ctx = abrir_contexto(pw, audio.env(), cfg()["headless"])
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        page.goto("https://meet.google.com/", wait_until="domcontentloaded", timeout=60000)
        time.sleep(6)
        page.screenshot(path=str(pasta / "meet-inicio.png"))
        txt = page.inner_text("body")[:2000]
        logado = (bool(re.search(r"nova reunião|new meeting|iniciar uma reunião|start a meeting", txt, re.I))
                  or "meet.google.com/home" in page.url) and "accounts.google.com" not in page.url
        log("Meet abriu:", page.url, "| logado:", logado, "| print:", pasta / "meet-inicio.png")
        ctx.close()
    return logado


def main():
    ap = argparse.ArgumentParser(prog="reuniao-bot")
    sp = ap.add_subparsers(dest="cmd", required=True)
    e = sp.add_parser("entrar"); e.add_argument("link"); e.add_argument("--titulo"); e.add_argument("--fim-previsto", type=float)
    e.add_argument("--visivel", action="store_true", help="Chrome com janela (DISPLAY=:1) em vez de headless")
    e.add_argument("--sem-processar", action="store_true"); e.add_argument("--convidados", default="[]")
    e.add_argument("--aqui", action="store_true", help="roda neste terminal em vez de numa unidade systemd-run")
    p = sp.add_parser("processar"); p.add_argument("pasta")
    a = sp.add_parser("agenda"); a.add_argument("--uma-vez", action="store_true")
    t = sp.add_parser("teste"); t.add_argument("--meet", action="store_true"); t.add_argument("--sem-whatsapp", action="store_true")
    for n in ("login", "pendentes", "parar", "retomar", "status", "proximas", "teste-meet"):
        sp.add_parser(n)
    a = ap.parse_args()
    if a.cmd == "entrar" and not a.aqui and not os.environ.get("INVOCATION_ID"):
        # fora do systemd: relança como unidade própria (sobrevive a restart do manager; CLAUDE.md)
        unit = f"reuniao-bot-manual-{dt.datetime.now():%H%M%S}"
        args = [x for x in sys.argv[1:]]
        r = sh("systemd-run", "--user", f"--unit={unit}", "--collect", "-p", "KillSignal=SIGTERM", "-p", "TimeoutStopSec=60",
               "-E", "PYTHONUNBUFFERED=1", sys.executable, str(BASE / "bot.py"), *args)
        print(r.stderr.strip() or r.stdout.strip())
        print(f"acompanhar: journalctl --user -u {unit} -f   |   sair da reunião: systemctl --user stop {unit}")
        return
    if a.cmd == "entrar":
        entrar(a.link, a.titulo, a.fim_previsto, headless=False if a.visivel else None, processar_depois=not a.sem_processar,
               convidados=json.loads(a.convidados))
    elif a.cmd == "processar": processar(a.pasta)
    elif a.cmd == "pendentes": pendentes()
    elif a.cmd == "agenda": agenda_loop(a.uma_vez)
    elif a.cmd == "proximas":
        for ev in eventos(7):
            print(dt.datetime.fromtimestamp(ev["inicio"] / 1000).strftime("%d/%m %H:%M"), ev["tipo"], ev["titulo"], ev["meet"])
    elif a.cmd == "teste": teste(a.meet, entregar=not a.sem_whatsapp)
    elif a.cmd == "teste-meet": teste_meet()
    elif a.cmd == "login": login()
    elif a.cmd == "parar": parar_tudo()
    elif a.cmd == "retomar": retomar()
    elif a.cmd == "status": status()


if __name__ == "__main__":
    main()
