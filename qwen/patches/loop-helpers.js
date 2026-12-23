const qwenLoops = new Map(); // conversa -> timer do /loop
function stopQwenLoop(c) { clearInterval(qwenLoops.get(c.id)); qwenLoops.delete(c.id); if (c.qwenLoop) { c.qwenLoop = null; saveConv(c); } }
function startQwenLoop(c) {
  clearInterval(qwenLoops.get(c.id));
  qwenLoops.set(c.id, setInterval(() => {
    const x = convs.get(c.id);
    if (!x?.qwen || !x.qwenLoop) { clearInterval(qwenLoops.get(c.id)); qwenLoops.delete(c.id); return; }
    if (running.has(x.id) || x.queue?.length) return; // ainda trabalhando: pula esta rodada
    runTurn(x, x.qwenLoop.prompt);
  }, c.qwenLoop.ms));
}
setTimeout(() => { for (const c of convs.values()) if (c.qwen && c.qwenLoop) startQwenLoop(c); }, 5000); // loops sobrevivem a reinício

