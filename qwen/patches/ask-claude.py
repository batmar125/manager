import os
MGR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # raiz do manager
p=MGR + '/server.mjs'; s=open(p).read()
def rep(a,b):
    global s
    assert s.count(a)==1, a[:70]; s=s.replace(a,b)
rep('''  ...(c.model && { model: c.model }),
  ...(c.effort && { effort: c.effort }),
});''','''  ...(c.model && { model: c.model }),
  ...(c.effort && { effort: c.effort }),
  ...(c.restricted && restrictedOptions(c)),
});

// Sessões do Claude abertas pelo Qwen (ferramenta ask_claude): o pedido vem de um modelo sem filtro, então a sessão não herda
// os poderes do manager. Sem MCPs (WhatsApp, e-mail…), sem Chrome, sem Bash/escrita/subagentes; só lê a pasta da conversa e a web.
const RESTRICTED_OK = new Set(["Read", "Grep", "Glob", "WebSearch", "WebFetch", "TodoWrite"]);
function restrictedOptions(c) {
  const base = resolve(c.cwd);
  const inside = (p) => { const r = resolve(base, String(p)); return r === base || r.startsWith(base + "/"); };
  return {
    permissionMode: "default", allowDangerouslySkipPermissions: false, additionalDirectories: [],
    extraArgs: { "strict-mcp-config": null }, mcpServers: {},
    disallowedTools: ["Bash", "BashOutput", "KillShell", "Write", "Edit", "MultiEdit", "NotebookEdit", "Agent", "Task", "Skill", "SendMessage", "Workflow", "CronCreate", "RemoteTrigger", "PushNotification", "EnterWorktree"],
    canUseTool: async (name, input) => {
      if (!RESTRICTED_OK.has(name)) return { behavior: "deny", message: `Sessão restrita (pedida pelo Qwen): ${name} não é permitido.` };
      const path = input.file_path || input.path;
      if (path && !inside(path)) return { behavior: "deny", message: `Sessão restrita: só a pasta ${base} pode ser lida.` };
      return { behavior: "allow", updatedInput: input };
    },
  };
}''')
open(p,'w').write(s)
