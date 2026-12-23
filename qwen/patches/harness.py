import os
MGR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # raiz do manager
p=MGR + '/server.mjs'; s=open(p).read()
def rep(a,b):
    global s
    assert s.count(a)==1, a[:70]; s=s.replace(a,b)
start=s.index('    let prompt = text;\n    if (m) { if (!c.qwen)')
end=s.index('    msg.result = { ok: true, ms: Date.now() - r.startedAt, cost: 0 };')
new=open(MGR + '/qwen/patches/turn-body.js').read()
s=s[:start]+new+s[end:]
rep('''    for (const p of msg.parts) if (p.kind === "tool") { clearTimeout(p._t);''','''    r.inject = null;
    for (const p of msg.parts) if (p.kind === "tool") { clearTimeout(p._t);''')
rep('''      c.qwen = false; setMeta();''','''      c.qwen = false; c.goal = null; stopQwenLoop(c); setMeta();''')
rep('async function runQwenTurn(c, text) {', open(MGR + '/qwen/patches/loop-helpers.js').read() + 'async function runQwenTurn(c, text) {')
rep('qwen: !!c.qwen, pinned:','qwen: !!c.qwen, qwenLoop: c.qwenLoop?.every || null, pinned:')
open(p,'w').write(s)
