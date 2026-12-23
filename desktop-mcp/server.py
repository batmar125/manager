#!/usr/bin/env python3
"""MCP "desktop" do manager: computer use do desktop X11 local (xdotool + ImageMagick + wmctrl).
Servidor MCP stdio só com a biblioteca padrão (JSON-RPC 2.0, uma mensagem por linha).

Coordenadas: click/move/drag/scroll recebem coordenadas da IMAGEM do último screenshot (convertidas pela
escala e pelo recorte dele). Passe coords="tela" para usar pixels reais da tela.
DISPLAY: descoberto a cada chamada pela sessão gráfica do usuário (gnome-shell/Xorg dele em /proc);
DESKTOP_MCP_DISPLAY / DESKTOP_MCP_XAUTHORITY sobrepõem.
Cada ação vai para <manager>/state/desktop-mcp.log (ou DESKTOP_MCP_LOG).
Regras do manager (confirmação para ações que saem da máquina, app de banco/pagamento) valem — a ferramenta não decide isso."""
import base64, json, os, re, shutil, subprocess, sys, time
from pathlib import Path

NOME, VERSAO = "desktop", "1.0.0"
LOG = Path(os.environ.get("DESKTOP_MCP_LOG") or Path(__file__).resolve().parent.parent / "state/desktop-mcp.log")
MAX_W = 1366
PROTOCOLOS = ["2025-06-18", "2025-03-26", "2024-11-05"]
UID = os.getuid()

# mapeamento do último screenshot: tela = off + img * escala
MAPA = {"escala": None, "ox": 0, "oy": 0, "escala_cheia": None}


# ---------------------------------------------------------------- utilidades
def log(acao, args, res=""):
    try:
        LOG.parent.mkdir(parents=True, exist_ok=True)
        a = dict(args or {})
        if isinstance(a.get("text"), str) and len(a["text"]) > 200:
            a["text"] = a["text"][:200] + f"...(+{len(a['text']) - 200})"
        nova = not LOG.exists()
        with LOG.open("a") as f:
            f.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')}\t{acao}\t{json.dumps(a, ensure_ascii=False)}\t{res}\n")
        if nova: os.chmod(LOG, 0o600)
    except Exception:
        pass


def _env_de(pid):
    try:
        st = os.stat(f"/proc/{pid}")
        if st.st_uid != UID: return None
        raw = Path(f"/proc/{pid}/environ").read_bytes().split(b"\0")
        env = dict(x.decode(errors="replace").split("=", 1) for x in raw if b"=" in x)
        if env.get("DISPLAY"): return {"DISPLAY": env["DISPLAY"], "XAUTHORITY": env.get("XAUTHORITY", "")}
    except Exception:
        return None


def _funciona(d):
    env = dict(os.environ, DISPLAY=d["DISPLAY"])
    if d.get("XAUTHORITY"): env["XAUTHORITY"] = d["XAUTHORITY"]
    try:
        r = subprocess.run(["xdotool", "getdisplaygeometry"], env=env, capture_output=True, text=True, timeout=5)
        return r.returncode == 0
    except Exception:
        return False


def display():
    """Acha DISPLAY/XAUTHORITY da sessão gráfica do usuário. Retorna env pronto ou lança erro explicativo."""
    cands = []
    if os.environ.get("DESKTOP_MCP_DISPLAY"):
        cands.append({"DISPLAY": os.environ["DESKTOP_MCP_DISPLAY"], "XAUTHORITY": os.environ.get("DESKTOP_MCP_XAUTHORITY", "")})
    for nome in ("gnome-shell", "gnome-session-binary", "Xorg", "Xwayland", "xfce4-session", "plasmashell"):
        try:
            pids = subprocess.run(["pgrep", "-u", str(UID), "-x", nome], capture_output=True, text=True).stdout.split()
        except Exception:
            pids = []
        for p in pids:
            e = _env_de(p)
            if e: cands.append(e)
    if os.environ.get("DISPLAY"):
        cands.append({"DISPLAY": os.environ["DISPLAY"], "XAUTHORITY": os.environ.get("XAUTHORITY", "")})
    cands.append({"DISPLAY": ":1", "XAUTHORITY": f"/run/user/{UID}/gdm/Xauthority"})
    vistos = set()
    for c in cands:
        k = (c["DISPLAY"], c.get("XAUTHORITY"))
        if k in vistos: continue
        vistos.add(k)
        if _funciona(c):
            env = dict(os.environ, DISPLAY=c["DISPLAY"])
            if c.get("XAUTHORITY"): env["XAUTHORITY"] = c["XAUTHORITY"]
            else: env.pop("XAUTHORITY", None)
            return env
    raise RuntimeError("Sem sessão gráfica acessível (o usuário está deslogado do desktop / tela de login do GDM?). "
                       f"Tentei: {[k[0] for k in vistos]}")


def run(cmd, env, binario=False, timeout=20):
    r = subprocess.run(cmd, env=env, capture_output=True, timeout=timeout)
    if r.returncode != 0:
        raise RuntimeError(f"{cmd[0]} falhou ({r.returncode}): {r.stderr.decode(errors='replace').strip()[:400]}")
    return r.stdout if binario else r.stdout.decode(errors="replace")


def geometria(env):
    w, h = run(["xdotool", "getdisplaygeometry"], env).split()
    return int(w), int(h)


def escala_padrao(env):
    if MAPA["escala"] is None:
        w, _ = geometria(env)
        e = max(1.0, w / MAX_W)
        MAPA.update(escala=e, ox=0, oy=0, escala_cheia=e)


def para_tela(x, y, env, coords="imagem"):
    if coords == "tela": return int(round(x)), int(round(y))
    escala_padrao(env)
    return int(round(MAPA["ox"] + x * MAPA["escala"])), int(round(MAPA["oy"] + y * MAPA["escala"]))


def para_imagem(X, Y):
    e = MAPA["escala"] or 1.0
    return round((X - MAPA["ox"]) / e), round((Y - MAPA["oy"]) / e)


BOTAO = {"left": "1", "esquerdo": "1", "middle": "2", "meio": "2", "right": "3", "direito": "3"}
TECLAS = {"enter": "Return", "return": "Return", "esc": "Escape", "escape": "Escape", "tab": "Tab",
          "backspace": "BackSpace", "delete": "Delete", "del": "Delete", "space": "space", "espaco": "space",
          "up": "Up", "down": "Down", "left": "Left", "right": "Right", "home": "Home", "end": "End",
          "pageup": "Prior", "pagedown": "Next", "pgup": "Prior", "pgdn": "Next", "cmd": "super", "win": "super",
          "meta": "super", "control": "ctrl"}


def norm_tecla(combo):
    return "+".join(TECLAS.get(p.lower(), p) for p in combo.split("+"))


def txt(s): return {"content": [{"type": "text", "text": s}]}


# ---------------------------------------------------------------- ferramentas
def t_screenshot(a):
    env = display()
    W, H = geometria(env)
    escala_padrao(env)
    reg = a.get("region")
    if reg:
        coords = a.get("coords", "imagem")
        e = 1.0 if coords == "tela" else (MAPA["escala_cheia"] or max(1.0, W / MAX_W))
        X, Y = int(reg["x"] * e), int(reg["y"] * e)
        RW, RH = int(reg["width"] * e), int(reg["height"] * e)
        X, Y = max(0, min(X, W - 1)), max(0, min(Y, H - 1))
        RW, RH = max(1, min(RW, W - X)), max(1, min(RH, H - Y))
    else:
        X, Y, RW, RH = 0, 0, W, H
    bruto = run(["import", "-silent", "-window", "root", "png:-"], env, binario=True, timeout=30)
    conv = ["convert", "png:-"]
    if reg: conv += ["-crop", f"{RW}x{RH}+{X}+{Y}", "+repage"]
    escala = max(1.0, RW / MAX_W)
    if escala > 1.0: conv += ["-resize", f"{MAX_W}x"]
    conv += ["-strip", "png:-"]
    r = subprocess.run(conv, input=bruto, capture_output=True, timeout=30)
    if r.returncode != 0: raise RuntimeError("convert falhou: " + r.stderr.decode(errors="replace")[:300])
    png = r.stdout
    iw, ih = round(RW / escala), round(RH / escala)
    MAPA.update(escala=escala, ox=X, oy=Y)
    if not reg: MAPA["escala_cheia"] = escala
    if a.get("save_path"):
        p = Path(a["save_path"]).expanduser(); p.parent.mkdir(parents=True, exist_ok=True); p.write_bytes(png)
    info = (f"Tela {W}x{H} (DISPLAY={env['DISPLAY']}). Imagem {iw}x{ih} = recorte {RW}x{RH}+{X}+{Y}, "
            f"escala {escala:.4f} (pixel da tela = {X} + x_img*{escala:.4f}, {Y} + y_img*{escala:.4f}). "
            "click/move/drag/scroll usam coordenadas desta imagem.")
    if len(png) < 3000:
        info += " AVISO: imagem de uma cor só; a tela deve estar apagada (DPMS/bloqueio). Mover o mouse acorda o monitor."
    log("screenshot", a, f"{iw}x{ih} esc={escala:.4f}")
    return {"content": [{"type": "image", "data": base64.b64encode(png).decode(), "mimeType": "image/png"},
                        {"type": "text", "text": info}]}


def t_click(a):
    env = display()
    X, Y = para_tela(a["x"], a["y"], env, a.get("coords", "imagem"))
    b = BOTAO.get(str(a.get("button", "left")).lower(), "1")
    cmd = ["xdotool", "mousemove", "--sync", str(X), str(Y), "click"]
    if a.get("double"): cmd += ["--repeat", "2", "--delay", "80"]
    run(cmd + [b], env)
    log("click", a, f"tela=({X},{Y})")
    return txt(f"clique {'duplo ' if a.get('double') else ''}botão {b} em tela ({X},{Y})")


def t_move(a):
    env = display()
    X, Y = para_tela(a["x"], a["y"], env, a.get("coords", "imagem"))
    run(["xdotool", "mousemove", "--sync", str(X), str(Y)], env)
    log("move", a, f"tela=({X},{Y})")
    return txt(f"mouse em tela ({X},{Y})")


def t_drag(a):
    env = display()
    c = a.get("coords", "imagem")
    X1, Y1 = para_tela(a["x1"], a["y1"], env, c)
    X2, Y2 = para_tela(a["x2"], a["y2"], env, c)
    b = BOTAO.get(str(a.get("button", "left")).lower(), "1")
    run(["xdotool", "mousemove", "--sync", str(X1), str(Y1), "mousedown", b], env)
    try:
        passos = 12
        for i in range(1, passos + 1):
            run(["xdotool", "mousemove", str(X1 + (X2 - X1) * i // passos), str(Y1 + (Y2 - Y1) * i // passos)], env)
            time.sleep(0.02)
    finally:
        run(["xdotool", "mouseup", b], env)
    log("drag", a, f"tela=({X1},{Y1})->({X2},{Y2})")
    return txt(f"arrastou de ({X1},{Y1}) para ({X2},{Y2}) na tela")


def t_type(a):
    env = display()
    d = int(a.get("delay_ms", 12))
    run(["xdotool", "type", "--delay", str(d), "--", a["text"]], env, timeout=60 + len(a["text"]) * d / 1000)
    log("type_text", a, f"{len(a['text'])} chars")
    return txt(f"digitou {len(a['text'])} caracteres")


def t_key(a):
    env = display()
    combos = [norm_tecla(k) for k in a["keys"].split()]
    run(["xdotool", "key", "--delay", "60", "--"] + combos, env)
    log("key", a, " ".join(combos))
    return txt("teclas: " + " ".join(combos))


def t_scroll(a):
    env = display()
    d = str(a.get("direction", "down")).lower()
    b = {"up": "4", "cima": "4", "down": "5", "baixo": "5", "left": "6", "esquerda": "6", "right": "7", "direita": "7"}[d]
    n = max(1, int(a.get("amount", 3)))
    cmd = ["xdotool"]
    pos = ""
    if a.get("x") is not None and a.get("y") is not None:
        X, Y = para_tela(a["x"], a["y"], env, a.get("coords", "imagem"))
        cmd += ["mousemove", "--sync", str(X), str(Y)]; pos = f" em ({X},{Y})"
    run(cmd + ["click", "--repeat", str(n), "--delay", "40", b], env)
    log("scroll", a, f"botao={b}x{n}{pos}")
    return txt(f"rolou {d} {n}x{pos}")


def t_list_windows(a):
    env = display()
    ativa = ""
    try: ativa = hex(int(run(["xdotool", "getactivewindow"], env).strip()))
    except Exception: pass
    jan = []
    if shutil.which("wmctrl"):
        for l in run(["wmctrl", "-lpG"], env).splitlines():
            p = l.split(None, 8)
            if len(p) < 8: continue
            wid = hex(int(p[0], 16))
            jan.append({"id": wid, "desktop": int(p[1]), "pid": int(p[2]), "x": int(p[3]), "y": int(p[4]),
                        "w": int(p[5]), "h": int(p[6]), "titulo": p[8] if len(p) > 8 else "", "ativa": wid == ativa})
    else:
        for wid in run(["xdotool", "search", "--onlyvisible", "--name", "."], env).split():
            try: nome = run(["xdotool", "getwindowname", wid], env).strip()
            except Exception: nome = ""
            jan.append({"id": hex(int(wid)), "titulo": nome, "ativa": hex(int(wid)) == ativa})
    log("list_windows", a, f"{len(jan)} janelas")
    return txt(json.dumps(jan, ensure_ascii=False, indent=1))


def t_focus(a):
    env = display()
    alvo = str(a.get("window", "")).strip()
    if not alvo: raise ValueError("informe window (id 0x... ou parte do título)")
    if re.fullmatch(r"0x[0-9a-fA-F]+|\d+", alvo):
        wid = str(int(alvo, 16) if alvo.lower().startswith("0x") else int(alvo))
    else:
        ids = run(["xdotool", "search", "--onlyvisible", "--name", re.escape(alvo)], env).split()
        if not ids: raise RuntimeError(f"nenhuma janela visível com '{alvo}' no título")
        wid = ids[-1]
    if shutil.which("wmctrl"):
        run(["wmctrl", "-ia", hex(int(wid))], env)
    else:
        run(["xdotool", "windowactivate", "--sync", wid], env)
    nome = run(["xdotool", "getwindowname", wid], env).strip()
    log("focus_window", a, f"{hex(int(wid))} {nome}")
    return txt(f"foco em {hex(int(wid))}: {nome}")


def t_cursor(a):
    env = display()
    o = dict(l.split("=", 1) for l in run(["xdotool", "getmouselocation", "--shell"], env).split())
    X, Y = int(o["X"]), int(o["Y"])
    escala_padrao(env)
    ix, iy = para_imagem(X, Y)
    log("cursor_position", a, f"({X},{Y})")
    return txt(json.dumps({"tela": {"x": X, "y": Y}, "imagem": {"x": ix, "y": iy}, "janela": hex(int(o.get("WINDOW", 0)))}))


XY = {"x": {"type": "number"}, "y": {"type": "number"}}
COORDS = {"coords": {"type": "string", "enum": ["imagem", "tela"], "default": "imagem",
                     "description": "imagem = coordenadas do último screenshot (padrão); tela = pixels reais"}}
TOOLS = [
    ("screenshot", t_screenshot, "Captura a tela (PNG, no máx. 1366 px de largura) e informa a escala. Tire antes e depois de agir. "
     "region opcional {x,y,width,height} em coordenadas do último screenshot da tela inteira (ou coords=tela).",
     {"type": "object", "properties": {"region": {"type": "object", "properties": {"x": {"type": "number"}, "y": {"type": "number"},
      "width": {"type": "number"}, "height": {"type": "number"}}, "required": ["x", "y", "width", "height"]},
      "save_path": {"type": "string", "description": "opcional: salva o PNG também neste arquivo"}, **COORDS}}),
    ("click", t_click, "Clica em (x,y) da imagem do último screenshot. button left|right|middle; double=true para duplo clique.",
     {"type": "object", "properties": {**XY, "button": {"type": "string", "enum": ["left", "right", "middle"], "default": "left"},
      "double": {"type": "boolean", "default": False}, **COORDS}, "required": ["x", "y"]}),
    ("move", t_move, "Move o mouse para (x,y) da imagem do último screenshot.",
     {"type": "object", "properties": {**XY, **COORDS}, "required": ["x", "y"]}),
    ("drag", t_drag, "Arrasta com o botão pressionado de (x1,y1) até (x2,y2), coordenadas da imagem.",
     {"type": "object", "properties": {"x1": {"type": "number"}, "y1": {"type": "number"}, "x2": {"type": "number"}, "y2": {"type": "number"},
      "button": {"type": "string", "enum": ["left", "right", "middle"], "default": "left"}, **COORDS}, "required": ["x1", "y1", "x2", "y2"]}),
    ("type_text", t_type, "Digita texto na janela com foco (xdotool type). Não use para senhas sem o usuário pedir.",
     {"type": "object", "properties": {"text": {"type": "string"}, "delay_ms": {"type": "integer", "default": 12}}, "required": ["text"]}),
    ("key", t_key, "Aperta teclas/atalhos, separados por espaço: 'ctrl+l', 'Return', 'alt+Tab', 'ctrl+shift+t Escape'. Nomes xdotool/X keysym.",
     {"type": "object", "properties": {"keys": {"type": "string"}}, "required": ["keys"]}),
    ("scroll", t_scroll, "Rola a roda do mouse (up/down/left/right) amount vezes; (x,y) opcional para posicionar antes.",
     {"type": "object", "properties": {"direction": {"type": "string", "enum": ["up", "down", "left", "right"], "default": "down"},
      "amount": {"type": "integer", "default": 3}, **XY, **COORDS}}),
    ("list_windows", t_list_windows, "Lista janelas (id, título, pid, geometria em pixels da tela, qual está ativa).",
     {"type": "object", "properties": {}}),
    ("focus_window", t_focus, "Ativa/traz para frente uma janela pelo id (0x...) ou por parte do título.",
     {"type": "object", "properties": {"window": {"type": "string"}}, "required": ["window"]}),
    ("cursor_position", t_cursor, "Posição atual do mouse em pixels da tela e em coordenadas do último screenshot.",
     {"type": "object", "properties": {}}),
]
FUNCS = {n: f for n, f, _, _ in TOOLS}


# ---------------------------------------------------------------- JSON-RPC
def responder(id_, result=None, error=None):
    m = {"jsonrpc": "2.0", "id": id_}
    if error is not None: m["error"] = error
    else: m["result"] = result
    sys.stdout.write(json.dumps(m, ensure_ascii=False) + "\n"); sys.stdout.flush()


def tratar(msg):
    met, id_, p = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if id_ is None:  # notificação (notifications/initialized, cancelled...)
        return
    if met == "initialize":
        v = p.get("protocolVersion")
        responder(id_, {"protocolVersion": v if v in PROTOCOLOS else PROTOCOLOS[0],
                        "capabilities": {"tools": {"listChanged": False}},
                        "serverInfo": {"name": NOME, "version": VERSAO},
                        "instructions": "Computer use do desktop X11 do usuário. Tire screenshot antes e depois de agir; "
                                        "coordenadas = da última imagem. Prefira o MCP do Chrome para sites. "
                                        "Nada em app de banco/pagamento ou que saia da máquina sem confirmação do usuário."})
    elif met == "ping":
        responder(id_, {})
    elif met == "tools/list":
        responder(id_, {"tools": [{"name": n, "description": d, "inputSchema": s} for n, _, d, s in TOOLS]})
    elif met == "tools/call":
        nome, args = p.get("name"), p.get("arguments") or {}
        if nome not in FUNCS:
            return responder(id_, error={"code": -32602, "message": f"ferramenta desconhecida: {nome}"})
        try:
            responder(id_, FUNCS[nome](args))
        except Exception as e:
            log(nome, args, f"ERRO {e}")
            responder(id_, {"content": [{"type": "text", "text": f"Erro: {e}"}], "isError": True})
    elif met in ("resources/list", "prompts/list"):
        responder(id_, {met.split("/")[0]: []})
    else:
        responder(id_, error={"code": -32601, "message": f"método não suportado: {met}"})


def main():
    for linha in sys.stdin:
        linha = linha.strip()
        if not linha: continue
        try:
            msg = json.loads(linha)
        except Exception:
            responder(None, error={"code": -32700, "message": "JSON inválido"}); continue
        for m in (msg if isinstance(msg, list) else [msg]):
            try: tratar(m)
            except Exception as e:
                if m.get("id") is not None: responder(m["id"], error={"code": -32603, "message": str(e)})


if __name__ == "__main__":
    main()
