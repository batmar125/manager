#!/usr/bin/env python3
"""Gera mascaras.list: o que fica ESCONDIDO dentro do /mnt/host/home do qwen-box (pasta inteira = 'd <path>', arquivo = 'f <path>').
O resto do home fica visível só para leitura. Rodado pelo box.sh scan (diário às 04h pelo qwen-box-scan.timer)."""
import os, re, sys, fnmatch
HOME = os.path.expanduser("~")
# raiz do manager (dois níveis acima deste script) e o sandbox do qwen, relativos ao home
MGR = os.path.relpath(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), HOME)
SANDBOX = os.path.join(MGR, "qwen/sandbox")
# pastas inteiras com credenciais, sessões ou perfis de navegador
DIRS = """.ssh .gnupg .aws .azure .docker .kube .config .mozilla .local/share .password-store .pki .claude .codex .cline .codeium
.continue .commandcode .codebuddy .cursor .vscode .anydesk .dotnet .ollama .streamlit .minecraft .vastai .gemini
.vscode-server .agents .claude-tmp .terraform.d .oci .gcloud snap""".split() + [f"{MGR}/state", f"{MGR}/email-mcp/state"]
# pastas extras a esconder (relativas ao home), separadas por espaço: QWEN_MASK_DIRS="empresa/segredos .minhaapp"
DIRS += os.environ.get("QWEN_MASK_DIRS", "").split()
FILE_PATTERNS = [".env", ".env.*", "*.env", "*.pem", "*.key", "*.pfx", "*.p12", "*.jks", "*.keystore", "*.kdbx", "*.ovpn",
  "id_rsa*", "id_ed25519*", "id_ecdsa*", "*credential*", "*secret*", "*.token", "token.json", "tokens.json", "gh-pat",
  ".git-credentials", ".netrc", ".pgpass", ".npmrc", ".pypirc", ".yarnrc*", ".*_history", ".bash_history", ".lesshst",
  ".claude.json*", "whatsapp.db", "email-contas.json", "auth.json", "*cookies*", "service-account*.json", "*.sqlite-wal"]
KEEP = re.compile(r"(\.env\.(example|sample|template|dist)|_public\.pem|\.pub|token_usage\.json|\.(py|ts|tsx|js|mjs|cjs|map|go|rs|md|html|vue|svelte|java|php|sql|c|h|css|txt|ya?ml|json5|lock))$", re.I)
KEEP_CONTENT = re.compile(r"\.env\.(example|sample|template|dist)$|_public\.pem$|\.pub$", re.I)
PRUNE = {"node_modules", ".git", ".cache", ".venv", "venv", "site-packages", "__pycache__", ".rustup", ".cargo", ".npm", ".bun", "go", "miniconda3", ".conda"}
masked_dirs = [d for d in DIRS if os.path.isdir(os.path.join(HOME, d))]
masked_set = {os.path.join(HOME, d) for d in masked_dirs}
files = []
for root, dnames, fnames in os.walk(HOME):
    dnames[:] = [d for d in dnames if d not in PRUNE and os.path.join(root, d) not in masked_set and not os.path.islink(os.path.join(root, d))
                 and not os.path.join(root, d).startswith(os.path.join(HOME, SANDBOX))]
    for f in fnames:
        if any(fnmatch.fnmatch(f, p) for p in FILE_PATTERNS) and not KEEP.search(f):
            p = os.path.join(root, f)
            if os.path.isfile(p) and not os.path.islink(p): files.append(os.path.relpath(p, HOME))
# 2) arquivos cujo CONTEÚDO tem chave/segredo (código, config, deploy keys sem extensão)
import subprocess, shutil
RG = shutil.which("rg")
PREFIX = [RG] if RG else ["docker", "run", "--rm", "--network", "none", "-u", "1000", "-v", f"{HOME}:/h:ro", "-w", "/h", "qwen-box:latest", "rg"]
if True:
    pats = [r"sk-ant-[a-zA-Z0-9_-]{20,}", r"ghp_[A-Za-z0-9]{30,}", r"github_pat_[A-Za-z0-9_]{30,}", r"gho_[A-Za-z0-9]{30,}", r"AKIA[0-9A-Z]{16}",
            r"BEGIN (RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY", r"sk-[A-Za-z0-9_-]{40,}", r"xox[bpa]-[A-Za-z0-9-]{20,}", r"AIza[0-9A-Za-z_-]{35}",
            r"(?i)(postgres(ql)?|mysql|mongodb(\+srv)?|redis|amqp)://[^:\s/]+:[^@\s]{4,}@[^:/\s?'\x22]+"]
    args = PREFIX + ["--hidden", "--no-messages", "--max-filesize", "2M", "-g", "!node_modules", "-g", "!.git", "-g", "!*.min.js", "-g", "!site-packages"]
    for d in masked_dirs: args += ["-g", f"!/{d}/**"]
    args += ["-g", f"!/{SANDBOX}/**"]
    for pt in pats: args += ["-e", pt]
    r = subprocess.run(args + ["-o", "-N", "--with-filename", "."], cwd=HOME, capture_output=True, text=True, timeout=900)
    if r.returncode > 1: sys.exit("busca por conteúdo falhou: " + r.stderr[-500:])
    CONN = re.compile(r"(?i)^[a-z+]+://([^:\s/]+):([^@\s]+)@([^:/\s?]+)")
    LOCAL_HOSTS = {"localhost", "127.0.0.1", "0.0.0.0", "db", "postgres", "postgresql", "redis", "mysql", "mongo", "mongodb", "host", "rabbitmq", "database", "example.com", "hostname", "server"}
    DEV_PASS = {"postgres", "password", "pass", "senha", "secret", "admin", "root", "test", "teste", "user", "changeme", "example", "123456", "guest", "dev"}
    found = set()
    for line in r.stdout.splitlines():
        f, _, m = line.partition(":")
        if not m: continue
        c = CONN.match(m)
        if c:
            pw, host = c.group(2), c.group(3).lower()
            if host in LOCAL_HOSTS or host.startswith("${") or pw.lower() in DEV_PASS or any(x in pw for x in "${<*%") or pw.isupper(): continue
        if KEEP_CONTENT.search(f): continue
        found.add(os.path.normpath(f))
    found = sorted(found)
    print(f"conteúdo: {len(found)} arquivos com chave/senha")
    files += found
files = sorted(set(files))
out = [f"d {d}" for d in masked_dirs] + [f"f {f}" for f in files]
open(sys.argv[1] if len(sys.argv) > 1 else "mascaras.list", "w").write("\n".join(out) + "\n")
print(f"{len(masked_dirs)} pastas, {len(files)} arquivos escondidos")
