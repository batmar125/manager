#!/usr/bin/env python3
"""Fila de respostas estilo WhatsApp. Lê workspace/respostas-<data>/fila-*.json, mostra o contexto real do chat
(somente leitura no banco do bridge) e envia pelo bridge só quando o usuário aperta Enter. Registro em enviados.json.

Uso: server.py [porta] [pasta-fixa]. Variáveis: MANAGER_DIR (padrão: pasta acima deste script), FILA_TOKEN_FILE
(padrão: $MANAGER_DIR/state/token), WHATSAPP_STORE (store do whatsapp-bridge), WHATSAPP_BRIDGE (padrão http://127.0.0.1:18091),
FILA_BIND (padrão 0.0.0.0)."""
import json, glob, os, sqlite3, time, urllib.request, http.server, sys, hmac
from urllib.parse import urlparse, parse_qs
HOME = os.path.expanduser("~")
MGR = os.environ.get("MANAGER_DIR") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BRIDGE = os.environ.get("WHATSAPP_BRIDGE", "http://127.0.0.1:18091").rstrip("/")
PASTA_FIXA = sys.argv[2] if len(sys.argv) > 2 else None
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 7796
TOKEN = open(os.environ.get("FILA_TOKEN_FILE") or f"{MGR}/state/token").read().strip()
STORE = os.environ.get("WHATSAPP_STORE") or f"{HOME}/apps/whatsapp-mcp/whatsapp-bridge/store"
HTML = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "index.html"), "rb").read()

def ler(p, d):
    try: return json.load(open(p))
    except Exception: return d

def pastas():
    """Pastas de respostas, a mais nova primeiro (relida a cada pedido: antes ficava presa na do dia em que o serviço subiu)."""
    if PASTA_FIXA: return [PASTA_FIXA]
    return sorted((p for p in glob.glob(f"{MGR}/workspace/respostas-*") if os.path.isdir(p)), reverse=True)

def pasta(nome=""):
    ps = pastas()
    for p in ps:
        if nome and os.path.basename(p) == nome: return p
    return ps[0]

def enviados(P):
    """enviados.json é {id: {...}}; aceita também lista [{id,...}] (gravada por envios feitos fora da fila)."""
    e = ler(f"{P}/enviados.json", {})
    if isinstance(e, list): e = {x["id"]: {"estado": x.get("estado", "enviado"), **x} for x in e if isinstance(x, dict) and x.get("id")}
    return e if isinstance(e, dict) else {}

def depois(db, jid, desde):
    """Mensagens no chat depois que o rascunho foi escrito: rascunho pode estar velho (ex.: ele respondeu direto)."""
    eu = ele = 0
    for me, n in db.execute("select is_from_me,count(*) from messages where chat_jid=? and timestamp>? group by is_from_me", (jid, desde)):
        if me: eu = n
        else: ele = n
    return eu, ele

def fila(P):
    feitos = enviados(P)
    out = []
    try: db = sqlite3.connect(f"file:{STORE}/messages.db?mode=ro", uri=True)
    except Exception: db = None
    for f in sorted(glob.glob(f"{P}/fila-*.json")):
        itens = ler(f, [])
        desde = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(os.path.getmtime(f)))
        for x in (itens if isinstance(itens, list) else []):
            if not isinstance(x, dict) or not x.get("id") or x.get("tipo") == "ignorar": continue
            est = feitos.get(x["id"], {}).get("estado", "")
            eu, ele = depois(db, x["jid"], x.get("criado_em") or desde) if (db and not est and x.get("jid")) else (0, 0)
            out.append(dict(x, estado=est, fonte=os.path.basename(f), depois_eu=eu, depois_ele=ele))
    ordem = {"fila-hoje.json": 0, "fila-clientes.json": 1, "fila-negocios.json": 2, "fila-pessoal.json": 3}
    out.sort(key=lambda x: (x["estado"] != "", x.get("tipo") == "decisao", ordem.get(x["fonte"], 9)))
    return out

_NOMES = {"mt": None, "v": {}}
def nomes():
    """crm.json tem ~1,3 MB: lido de novo só quando muda (antes era relido a cada conversa aberta)."""
    p = os.environ.get("FILA_CRM_JSON") or f"{MGR}/workspace/pessoas/crm.json"
    try:
        mt = os.path.getmtime(p)
        if mt != _NOMES["mt"]:
            ps = json.load(open(p))["pessoas"]
            _NOMES.update(mt=mt, v={x["jid"].split("@")[0]: (x.get("nome_contato") or x["nome"]).split(" · ")[0] for x in ps if x.get("jid")})
    except Exception: pass
    return _NOMES["v"]

def historico(jid, n=25):
    db = sqlite3.connect(f"file:{STORE}/messages.db?mode=ro", uri=True)
    rows = db.execute("select timestamp,is_from_me,sender,media_type,content from messages where chat_jid=? order by timestamp desc limit ?", (jid, n)).fetchall()[::-1]
    nm = nomes()
    return [{"ts": r[0][:16], "eu": bool(r[1]), "quem": nm.get((r[2] or "").split("@")[0], ""), "midia": r[3] or "", "texto": r[4] or ""} for r in rows]

def marcar(P, i, estado, jid, texto=""):
    feitos = enviados(P)
    feitos[i] = {"at": time.strftime("%Y-%m-%d %H:%M:%S"), "jid": jid, "estado": estado, **({"texto": texto} if texto else {})}
    tmp = f"{P}/.enviados.tmp"; json.dump(feitos, open(tmp, "w"), ensure_ascii=False, indent=1); os.replace(tmp, f"{P}/enviados.json")

class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def ok(self):
        c = dict(x.split("=", 1) for x in (self.headers.get("Cookie") or "").replace(" ", "").split(";") if "=" in x)
        from urllib.parse import unquote
        return any(hmac.compare_digest(unquote(c.get(k, "")), TOKEN) for k in ("filatk", "mgr"))  # mgr = cookie da UI do manager (mesmo host)
    def resp(self, code, body, ctype="application/json", extra=None):
        b = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode()
        self.send_response(code); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(b)))
        for k, v in (extra or {}).items(): self.send_header(k, v)
        self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        u = urlparse(self.path); q = parse_qs(u.query)
        if u.path == "/" and q.get("t", [""])[0] == TOKEN:
            return self.resp(302, b"", "text/plain", {"Set-Cookie": f"filatk={TOKEN}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000", "Location": "/"})
        if not self.ok(): return self.resp(401, "Abra com ?t=TOKEN do manager".encode(), "text/plain; charset=utf-8")
        if u.path == "/": return self.resp(200, HTML, "text/html; charset=utf-8")
        if u.path == "/api/fila":
            P = pasta(q.get("pasta", [""])[0])
            return self.resp(200, {"pasta": os.path.basename(P), "pastas": [os.path.basename(p) for p in pastas()[:7]], "itens": fila(P)})
        if u.path == "/api/hist": return self.resp(200, historico(q["jid"][0], int(q.get("n", ["25"])[0])))
        self.resp(404, {})
    def do_POST(self):
        if not self.ok(): return self.resp(401, {})
        d = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        P = pasta(d.get("pasta", ""))
        if self.path == "/api/enviar":
            if enviados(P).get(d["id"], {}).get("estado") == "enviado": return self.resp(409, {"ok": False, "erro": "já enviado"})
            msg = (d.get("mensagem") or "").strip()
            if not msg: return self.resp(400, {"ok": False, "erro": "mensagem vazia"})
            req = urllib.request.Request(BRIDGE + "/api/send", json.dumps({"recipient": d["jid"], "message": msg}).encode(), {"Content-Type": "application/json"})
            try: r = json.load(urllib.request.urlopen(req, timeout=30))
            except Exception as e: r = {"success": False, "message": str(e)}
            anexo = next((x.get("anexo") for x in fila(P) if x["id"] == d["id"]), None)
            if r.get("success") and anexo:
                time.sleep(1.5)
                ra = urllib.request.Request(BRIDGE + "/api/send", json.dumps({"recipient": d["jid"], "message": "", "media_path": anexo}).encode(), {"Content-Type": "application/json"})
                try: r2 = json.load(urllib.request.urlopen(ra, timeout=60))
                except Exception as e: r2 = {"success": False, "message": str(e)}
                if not r2.get("success"):
                    marcar(P, d["id"], "enviado", d["jid"], msg)
                    return self.resp(200, {"ok": False, "erro": "texto enviado, mas o anexo falhou: " + r2.get("message", "")})
            if r.get("success"): marcar(P, d["id"], "enviado", d["jid"], msg)
            return self.resp(200, {"ok": bool(r.get("success")), "erro": r.get("message", "")})
        if self.path == "/api/pular":
            marcar(P, d["id"], "pulado", d["jid"]); return self.resp(200, {"ok": True})
        if self.path == "/api/desfazer":
            f = enviados(P)
            if f.get(d["id"], {}).get("estado") == "pulado": f.pop(d["id"]); json.dump(f, open(f"{P}/enviados.json", "w"), ensure_ascii=False, indent=1)
            return self.resp(200, {"ok": True})
        self.resp(404, {})

http.server.ThreadingHTTPServer((os.environ.get("FILA_BIND", "0.0.0.0"), PORT), H).serve_forever()
