"""MCP de e-mail do manager: várias contas Gmail/Workspace por IMAP+SMTP com senha de app.
Contas em <manager>/state/email-contas.json (chmod 600) ou no caminho de EMAIL_MCP_CONTAS; formato em
email-contas.example.json: [{"nome":"pessoal","email":"conta@example.com","senha":"xxxx xxxx xxxx xxxx"}]
(campos opcionais: "imap", "smtp", "de"). Anexos baixados vão para <manager>/workspace/email-anexos (ou EMAIL_MCP_ANEXOS).
Enviar e-mail a terceiros exige confirmação do usuário no chat (regra do manager) — a ferramenta não decide isso."""
import email, imaplib, json, os, re, smtplib, ssl, time
from email.header import decode_header, make_header
from email.message import EmailMessage
from email.utils import getaddresses, parsedate_to_datetime, make_msgid, formatdate
from pathlib import Path
from mcp.server.fastmcp import FastMCP

MGR = Path(os.environ.get("MANAGER_DIR") or Path(__file__).resolve().parent.parent)  # raiz do manager
CFG = Path(os.environ.get("EMAIL_MCP_CONTAS") or MGR / "state/email-contas.json")
DL = Path(os.environ.get("EMAIL_MCP_ANEXOS") or MGR / "workspace/email-anexos")
mcp = FastMCP("email")

def contas():
    if not CFG.exists(): return []
    return json.loads(CFG.read_text())

def conta(nome):
    cs = contas()
    if not cs: raise ValueError(f"Nenhuma conta configurada em {CFG}")
    if not nome: return cs[0]
    for c in cs:
        if nome.lower() in (c["nome"].lower(), c["email"].lower()): return c
    raise ValueError(f"Conta '{nome}' não existe. Contas: {[c['nome'] for c in cs]}")

def imap(c):
    m = imaplib.IMAP4_SSL(c.get("imap", "imap.gmail.com"), 993, ssl_context=ssl.create_default_context(), timeout=30)
    m.login(c["email"], c["senha"].replace(" ", ""))
    return m

def h(v): return str(make_header(decode_header(v))) if v else ""

def pasta(m, nome):
    """Resolve 'todos', 'enviados', 'rascunhos' para o nome real (Gmail localiza: [Gmail]/All Mail, [Gmail]/Todos os e-mails...)."""
    alvo = {"todos": r"\All", "enviados": r"\Sent", "rascunhos": r"\Drafts", "lixeira": r"\Trash", "spam": r"\Junk", "importante": r"\Important"}.get(nome.lower())
    if not alvo: return nome
    _, linhas = m.list()
    for l in linhas:
        s = l.decode()
        if alvo in s: return re.search(r'"([^"]+)"$|(\S+)$', s).group(1) or s.split()[-1]
    return "INBOX"

def corpo(msg, limite=20000):
    txt, html, anexos = [], [], []
    for p in msg.walk():
        if p.is_multipart(): continue
        fn = p.get_filename()
        if fn or (p.get_content_disposition() == "attachment"):
            anexos.append({"nome": h(fn) if fn else "(sem nome)", "tipo": p.get_content_type(), "bytes": len(p.get_payload(decode=True) or b"")})
            continue
        try: s = p.get_payload(decode=True).decode(p.get_content_charset() or "utf-8", "replace")
        except Exception: continue
        (txt if p.get_content_type() == "text/plain" else html if p.get_content_type() == "text/html" else []).append(s)
    t = "\n".join(txt).strip()
    if not t and html:
        t = re.sub(r"(?is)<(script|style).*?</\1>", "", "\n".join(html))
        t = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</tr>", "\n", t)
        t = re.sub(r"<[^>]+>", "", t)
        t = re.sub(r"&nbsp;", " ", t); t = re.sub(r"\n\s*\n+", "\n\n", t)
    return t[:limite], anexos

def resumo(uid, raw):
    msg = email.message_from_bytes(raw)
    try: data = parsedate_to_datetime(msg["Date"]).strftime("%d/%m/%Y %H:%M")
    except Exception: data = msg["Date"] or ""
    return {"uid": uid, "data": data, "de": h(msg["From"]), "para": h(msg["To"]), "assunto": h(msg["Subject"])}

@mcp.tool()
def listar_contas() -> list:
    """Contas de e-mail configuradas (nome e endereço) e se o login funciona."""
    out = []
    for c in contas():
        try: m = imap(c); m.logout(); ok = "ok"
        except Exception as e: ok = f"erro: {e}"
        out.append({"nome": c["nome"], "email": c["email"], "login": ok})
    return out or [{"aviso": f"nenhuma conta em {CFG}"}]

@mcp.tool()
def buscar_emails(consulta: str = "in:inbox", conta_nome: str = "", max: int = 20, pasta_nome: str = "todos") -> list:
    """Busca e-mails com a sintaxe de busca do Gmail (ex.: 'is:unread newer_than:1d', 'from:fulano has:attachment', 'subject:boleto').
    Retorna os mais recentes primeiro: uid, data, de, para, assunto. Use o uid em ler_email (mesma pasta)."""
    c = conta(conta_nome); m = imap(c)
    try:
        m.select(f'"{pasta(m, pasta_nome)}"', readonly=True)
        typ, d = m.uid("SEARCH", "X-GM-RAW", f'"{consulta}"'.encode()) if consulta else m.uid("SEARCH", None, "ALL")
        uids = d[0].split()[-max:][::-1]
        res = []
        for u in uids:
            _, md = m.uid("FETCH", u, "(BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE)] X-GM-LABELS FLAGS)")
            r = resumo(u.decode(), md[0][1]); r["lido"] = b"\\Seen" in md[0][0]; res.append(r)
        return res
    finally: m.logout()

@mcp.tool()
def ler_email(uid: str, conta_nome: str = "", pasta_nome: str = "todos", baixar_anexos: bool = False) -> dict:
    """Lê um e-mail inteiro (texto, anexos). Não marca como lido. baixar_anexos=True salva em <manager>/workspace/email-anexos/<conta>/<uid>/."""
    c = conta(conta_nome); m = imap(c)
    try:
        m.select(f'"{pasta(m, pasta_nome)}"', readonly=True)
        _, md = m.uid("FETCH", uid, "(BODY.PEEK[])")
        raw = md[0][1]; msg = email.message_from_bytes(raw)
        r = resumo(uid, raw); r["cc"] = h(msg["Cc"]); r["message_id"] = msg["Message-ID"]
        r["texto"], r["anexos"] = corpo(msg)
        if baixar_anexos:
            dest = DL / c["nome"] / uid; dest.mkdir(parents=True, exist_ok=True)
            for p in msg.walk():
                fn = p.get_filename()
                if fn and not p.is_multipart():
                    f = dest / re.sub(r"[/\\]", "_", h(fn)); f.write_bytes(p.get_payload(decode=True) or b"")
                    for a in r["anexos"]:
                        if a["nome"] == h(fn): a["arquivo"] = str(f)
        return r
    finally: m.logout()

def montar(c, para, assunto, texto, cc="", responder_uid="", anexos=None):
    msg = EmailMessage()
    msg["From"] = c.get("de") or c["email"]; msg["To"] = para
    if cc: msg["Cc"] = cc
    msg["Subject"] = assunto; msg["Date"] = formatdate(localtime=True); msg["Message-ID"] = make_msgid()
    if responder_uid:
        m = imap(c)
        try:
            m.select(f'"{pasta(m, "todos")}"', readonly=True)
            _, md = m.uid("FETCH", responder_uid, "(BODY.PEEK[HEADER.FIELDS (MESSAGE-ID REFERENCES)])")
            o = email.message_from_bytes(md[0][1])
            if o["Message-ID"]:
                msg["In-Reply-To"] = o["Message-ID"]; msg["References"] = ((o["References"] or "") + " " + o["Message-ID"]).strip()
        finally: m.logout()
    msg.set_content(texto)
    for a in anexos or []:
        p = Path(a).expanduser(); msg.add_attachment(p.read_bytes(), maintype="application", subtype="octet-stream", filename=p.name)
    return msg

@mcp.tool()
def criar_rascunho(para: str, assunto: str, texto: str, conta_nome: str = "", cc: str = "", responder_uid: str = "", anexos: list[str] = []) -> dict:
    """Cria um rascunho na pasta Rascunhos da conta (não envia). Seguro: nada sai da caixa do usuário."""
    c = conta(conta_nome); msg = montar(c, para, assunto, texto, cc, responder_uid, anexos)
    m = imap(c)
    try:
        r = m.append(f'"{pasta(m, "rascunhos")}"', "\\Draft", imaplib.Time2Internaldate(time.time()), msg.as_bytes())
        return {"ok": r[0] == "OK", "conta": c["email"], "assunto": assunto}
    finally: m.logout()

@mcp.tool()
def enviar_email(para: str, assunto: str, texto: str, conta_nome: str = "", cc: str = "", responder_uid: str = "", anexos: list[str] = [], confirmado_pelo_usuario: bool = False) -> dict:
    """ENVIA um e-mail por SMTP. Para terceiros, só depois de mostrar o rascunho exato no chat e o usuário responder "ok";
    então passe confirmado_pelo_usuario=True. responder_uid mantém a conversa (In-Reply-To)."""
    c = conta(conta_nome)
    proprio = all(a.lower() in [x["email"].lower() for x in contas()] for _, a in getaddresses([para, cc]) if a)
    if not (confirmado_pelo_usuario or proprio):
        return {"ok": False, "erro": "Mostre o rascunho exato ao usuário e espere o 'ok' antes de enviar (confirmado_pelo_usuario=True)."}
    msg = montar(c, para, assunto, texto, cc, responder_uid, anexos)
    with smtplib.SMTP_SSL(c.get("smtp", "smtp.gmail.com"), 465, context=ssl.create_default_context(), timeout=30) as s:
        s.login(c["email"], c["senha"].replace(" ", "")); s.send_message(msg)
    return {"ok": True, "de": c["email"], "para": para, "assunto": assunto}

if __name__ == "__main__":
    mcp.run()
