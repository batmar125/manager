    let prompt = text;
    if (m) { if (!c.qwen) { c.qwen = true; c.qwenHist = []; setMeta(); } prompt = (m[2] || "").trim(); }
    c.qwenHist ||= [];
    // /loop <N>m|<N>h <pedido> — repete o pedido no intervalo (mínimo 2 min); /loop stop encerra
    const lp = prompt.match(/^\/loop(?:\s+(stop|\d+\s*[mh]\b)\s*([\s\S]*))?$/i);
    if (lp) {
      if (!lp[1]) { say(c.qwenLoop ? `🔁 Loop ativo: a cada ${c.qwenLoop.every} → "${c.qwenLoop.prompt}". /loop stop encerra.` : "Sem loop. Use /loop 15m <pedido> (m ou h, mínimo 2m)."); return; }
      if (lp[1].toLowerCase() === "stop") { stopQwenLoop(c); setMeta(); say("🔁 Loop encerrado."); return; }
      const ms = parseInt(lp[1]) * (/h/i.test(lp[1]) ? 3600e3 : 60e3);
      if (ms < 120e3 || !lp[2].trim()) { say("Use /loop <N>m|<N>h <pedido>, mínimo 2m."); return; }
      c.qwenLoop = { every: lp[1].replace(/\s/g, ""), ms, prompt: lp[2].trim(), at: Date.now() }; startQwenLoop(c); setMeta();
      say(`🔁 Loop ligado: a cada ${c.qwenLoop.every} eu rodo "${c.qwenLoop.prompt}". Primeira rodada agora.\n\n`);
      prompt = c.qwenLoop.prompt;
    }
    // /goal <condição> — o verificador confere a cada parada e reabre o turno até cumprir; /goal clear encerra
    const g = prompt.match(/^\/goal(?:\s+([\s\S]*))?$/);
    if (g) {
      const arg = (g[1] || "").trim();
      if (!arg) { say(c.goal ? `🎯 Objetivo ativo (${c.goal.iterations}×): ${c.goal.condition}` : "Sem objetivo. Use /goal <condição>."); return; }
      if (arg === "clear") { c.goal = null; setMeta(); say("🎯 Objetivo encerrado."); return; }
      c.goal = { condition: arg, iterations: 0, at: Date.now() }; setMeta();
      prompt = `Objetivo: ${arg}\nTrabalhe até cumprir de verdade (com prova nos resultados das ferramentas). Um verificador confere quando você parar.`;
    }
    if (!(await qwen.healthy())) {
      activity(conv, { activity: "carregando o Qwen na GPU…" });
      say("☢️ Carregando o Qwen 3.8 27B na GPU (~16 GB)… ");
      const t0 = Date.now(); await qwen.ensureUp(abort.signal);
      say(`pronto em ${Math.round((Date.now() - t0) / 1000)} s.\n\n`);
    }
    if (!prompt) {
      say("**Modo Qwen ligado ☢️** — modelo local, sem filtro, nada sai para a Anthropic.\n\n"
        + "Ferramentas: 🔎 busca web · 🌐 ler página (só internet pública, rede local bloqueada) · 🧪 rodar código num sandbox sem internet e sem acesso aos seus arquivos (1 GB, 60 s).\n"
        + "Ele **não** tem WhatsApp, e-mail, terminal, Chrome nem seus arquivos.\n\n"
        + "Mesmo esqueleto do Claude: `/goal <condição>` (verificador reabre até cumprir), `/loop 15m <pedido>`, mensagens no meio do turno entram na hora, fila.\n\n`/qwen-off` desliga e tira o modelo da GPU.");
      return;
    }
    c.qwenHist.push({ role: "user", content: prompt });
    const pending = [];
    r.inject = (t) => { // mensagem enviada durante o turno entra na próxima rodada do modelo
      if (/^\/(qwen-off|goal|loop)\b/.test(t)) return false; // comandos vão para a fila
      pending.push(t);
      const part = { kind: "inject", text: t, at: Date.now() }; msg.parts.push(part); textPart = null;
      broadcast({ type: "tool", conv, part }); return true;
    };
    const goalPart = (status, t) => { const part = { kind: "goal", status, text: t }; msg.parts.push(part); textPart = null; broadcast({ type: "tool", conv, part }); if (status !== "pending") notify(c, "goal-" + status, t); };
    const closeThought = () => { if (thought) { thought.status = "done"; broadcast({ type: "tool_update", conv, part: thought }); thought = null; } };
    const turn = () => qwen.chat({
      hist: c.qwenHist, convId: c.id, signal: abort.signal, pullInject: () => pending.splice(0),
      onText: say,
      onReasoning: (t) => {
        if (!thought) { thought = { kind: "tool", id: "think" + Date.now(), name: "qwen · pensando", detail: "", input: "", status: "running", result: "" }; msg.parts.push(thought); textPart = null; broadcast({ type: "tool", conv, part: thought }); }
        thought.result += t; thought.detail = thought.result.replace(/\s+/g, " ").slice(-120);
        activity(conv, { activity: "pensando…" });
        if (!thought._t) { const th = thought; th._t = setTimeout(() => { th._t = null; broadcast({ type: "tool_update", conv, part: th }); }, 400); }
      },
      onToolStart: (id, name, args) => {
        closeThought();
        const icon = { web_search: "🔎", fetch_url: "🌐", run_code: "🧪" }[name] || "🔧";
        const part = { kind: "tool", id, name: `qwen · ${icon} ${name}`, detail: String(args.query || args.url || (args.code || "").split("\n")[0] || "").slice(0, 160), input: clip(JSON.stringify(args, null, 2)), status: "running" };
        tools.set(id, part); msg.parts.push(part); textPart = null;
        broadcast({ type: "tool", conv, part });
        activity(conv, { activity: `${name}: ${part.detail}` });
      },
      onToolEnd: (id, result, isErr) => { const p = tools.get(id); if (!p) return; p.status = isErr ? "error" : "done"; p.result = clip(result); broadcast({ type: "tool_update", conv, part: p }); },
      onPhase: (a) => activity(conv, { activity: a }),
    });
    await turn(); closeThought();
    let lastReason = null, stalls = 0;
    while (c.goal && !abort.signal.aborted) {
      activity(conv, { activity: "🎯 verificando o objetivo…" });
      const v = await qwen.verifyGoal({ hist: c.qwenHist, condition: c.goal.condition, signal: abort.signal });
      if (v.met) { goalPart("met", `Objetivo cumprido: ${c.goal.condition}\n${v.reason}`); c.goal = null; setMeta(); break; }
      c.goal.iterations++; c.goal.last = v.reason; setMeta();
      stalls = v.reason === lastReason ? stalls + 1 : 0; lastReason = v.reason;
      if (c.goal.iterations >= 30) { goalPart("capped", "30 continuações e o objetivo segue ativo. Mande \"continue\" para seguir ou /goal clear."); break; }
      if (stalls >= 2) { goalPart("paused", `O verificador repetiu o mesmo motivo 3×, então deve depender de você: ${v.reason}\nMande "continue" ou /goal clear.`); break; }
      goalPart("pending", v.reason);
      c.qwenHist.push({ role: "user", content: `[verificador do /goal] Ainda não cumprido: ${v.reason}\nContinue até cumprir: ${c.goal.condition}` });
      textPart = null; await turn(); closeThought();
    }
    if (pending.length) c.queue.unshift(...pending.splice(0)); // chegaram depois da última rodada: viram o próximo turno
