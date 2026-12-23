#!/usr/bin/env python3
"""Lançador do MCP "operador": agent-desktop (Vercel Labs, Apache-2.0) pela árvore de acessibilidade AT-SPI.

- Usa o binário compilado com o patch do manager (agent-desktop/target/release/agent-desktop), que NÃO chama
  Action.GetActions: no Ubuntu 22.04 o bridge ATK 2.38 aborta o app alvo nessa chamada (Chrome, VS Code, GTK3).
  Sem o binário corrigido, recusa subir (o binário oficial derruba apps). Nunca troque pelo binário do npm/release.
- Descobre DISPLAY/XAUTHORITY da sessão gráfica do usuário com a mesma função do MCP desktop; sem sessão,
  sobe assim mesmo e as ferramentas respondem que não há display/apps.
- Modo padrão: headless (ações semânticas pela acessibilidade, sem mover mouse nem roubar foco).
  OPERADOR_READONLY=1 serve só comandos que não mudam nada. Argumentos extras vão para `agent-desktop mcp`.
"""
import os, sys
from pathlib import Path

AQUI = Path(__file__).resolve().parent
BIN = AQUI / "agent-desktop/target/release/agent-desktop"

if not BIN.exists():
    sys.stderr.write(f"operador: binário corrigido não encontrado em {BIN}\n")
    sys.exit(1)

env = dict(os.environ)
try:
    sys.path.insert(0, str(AQUI.parent / "desktop-mcp"))
    import server as desktop  # só a função display(); não inicia o servidor (main() fica atrás do __name__)
    env.update({k: v for k, v in desktop.display().items() if k in ("DISPLAY", "XAUTHORITY")})
    if "XAUTHORITY" not in desktop.display():
        env.pop("XAUTHORITY", None)
except Exception as e:  # sem sessão gráfica: segue, a árvore AT-SPI fica vazia
    sys.stderr.write(f"operador: {e}\n")

env.setdefault("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
env.setdefault("DBUS_SESSION_BUS_ADDRESS", f"unix:path=/run/user/{os.getuid()}/bus")
env["AGENT_DESKTOP_HOME"] = env.get("AGENT_DESKTOP_HOME", str(Path.home() / ".agent-desktop"))
env.pop("AGENT_DESKTOP_ALLOW_GETACTIONS", None)  # garante o caminho seguro do patch

args = [str(BIN), "mcp"]  # sem --trace: snapshots trazem conteúdo privado da tela
if os.environ.get("OPERADOR_READONLY") == "1":
    args.append("--read-only")
args += sys.argv[1:]
os.execve(str(BIN), args, env)
