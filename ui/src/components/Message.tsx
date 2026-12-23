import { memo } from "preact/compat";
import { useContext, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { createContext } from "preact";
import { md, segments } from "../lib/md";
import { getJSON, base, tilde, size as fmtSize } from "../lib/api";
import { Icon } from "./Icon";
import { Button } from "../ui";
import type { Msg, Part, ToolPart, LogEntry } from "../lib/types";

// O compositor da conversa: blocos ```escolha mandam ou preenchem a resposta por aqui.
export const ComposerCtx = createContext<{ conv: string | null; send: (t: string) => void; fill: (t: string) => void }>({ conv: null, send: () => {}, fill: () => {} });

const fmtTime = (t?: number) => (t ? new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "");

// memo por identidade: só a mensagem ao vivo (objeto novo a cada quadro) é redesenhada.
export const Message = memo(function Message({ m, live }: { m: Msg; live: boolean }) {
  if (m.role === "user") {
    return (
      <div class="msg user">
        <div class="bubble">{m.text}</div>
        <time>{fmtTime(m.at)}</time>
      </div>
    );
  }
  const groups = groupParts(m.parts);
  return (
    <div class="msg bot">
      {groups.map((g, i) =>
        g.kind === "tools" ? <ToolGroup key={"g" + g.parts[0].id} parts={g.parts} live={live} />
        : g.p.kind === "text" ? <TextBlock key={i} text={g.p.text} live={live && i === groups.length - 1} />
        : g.p.kind === "goal" ? <div key={i} class={`goal ${g.p.status}`}><Icon n="target" size={15} /><div class="md" dangerouslySetInnerHTML={{ __html: md(g.p.text) }} /></div>
        : g.p.kind === "inject" ? <div key={i} class="msg user inject"><div class="bubble">{g.p.text}</div><time>no meio do turno</time></div>
        : null)}
      {live && !m.parts.length && <div class="thinking"><span class="orb" />pensando…</div>}
    </div>
  );
});

type Group = { kind: "tools"; parts: ToolPart[] } | { kind: "one"; p: Exclude<Part, ToolPart> };
function groupParts(parts: Part[]): Group[] {
  const out: Group[] = [];
  for (const p of parts) {
    if (p.kind === "tool") { const l = out[out.length - 1]; if (l?.kind === "tools") l.parts.push(p); else out.push({ kind: "tools", parts: [p] }); }
    else if (p.kind === "text" && !p.text.trim()) continue;
    else out.push({ kind: "one", p });
  }
  return out;
}

// --- texto com blocos especiais ----------------------------------------------------------------
function TextBlock({ text, live }: { text: string; live: boolean }) {
  const segs = useMemo(() => segments(text), [text]);
  return (
    <>
      {segs.map((s, i) =>
        s.t === "md" ? <div key={i} class="md" dangerouslySetInnerHTML={{ __html: md(s.text) }} onClick={copyCode} />
        : s.t === "escolha" ? <Escolha key={i} spec={s.spec} raw={s.raw} />
        : live ? <div key={i} class="emb wait"><Icon n="doc" size={15} />{s.t === "painel" ? s.nome : base(s.path)} <span class="muted">aparece quando a resposta terminar</span></div>
        : s.t === "painel" ? <Painel key={i} nome={s.nome} />
        : <Arquivo key={i} path={s.path} />)}
    </>
  );
}

// Botão "copiar" nos blocos de código: um clique no canto superior direito do <pre>.
function copyCode(e: MouseEvent) {
  const pre = (e.target as HTMLElement).closest("pre");
  if (!pre) return;
  const r = pre.getBoundingClientRect();
  if (e.clientX > r.right - 44 && e.clientY < r.top + 32) {
    navigator.clipboard?.writeText(pre.innerText); pre.classList.add("copied"); setTimeout(() => pre.classList.remove("copied"), 1200);
  }
}

// --- ferramentas: uma linha por sequência, abre para ver cada passo ------------------------------
const STATUS_ICO: Record<string, string> = { done: "✓", error: "✕", stopped: "■" };
function ToolGroup({ parts, live }: { parts: ToolPart[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  const running = parts.find((p) => p.status === "running");
  const errs = parts.filter((p) => p.status === "error").length;
  if (parts.length === 1) return <ToolCard p={parts[0]} />;
  const names = [...new Set(parts.map((p) => p.name.split(" · ")[0]))].slice(0, 4).join(", ");
  return (
    <div class={`tgroup ${open ? "open" : ""}`}>
      <button class="tg-h" onClick={() => setOpen(!open)} aria-expanded={open}>
        {running && live ? <span class="orb" /> : <span class={`ico ${errs ? "error" : "done"}`}>{errs ? "!" : "✓"}</span>}
        <span class="tg-n">{parts.length} passos</span>
        <span class="tg-d">{running && live ? `${running.name}${running.detail ? ": " + running.detail : ""}` : names}{errs ? ` · ${errs} com erro` : ""}</span>
        <span class="chev" />
      </button>
      {open && <div class="tg-b">{parts.map((p) => <ToolCard key={p.id} p={p} />)}</div>}
    </div>
  );
}

function ToolCard({ p }: { p: ToolPart }) {
  const conv = useContext(ComposerCtx).conv;
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState<ToolPart | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Detalhe só quando abre; se ainda está rodando, busca de novo a cada mudança.
  useEffect(() => {
    if (!open || !conv) return;
    if (full && full.status === p.status && (full.log?.length || 0) === (p.nlog || 0)) return;
    getJSON<ToolPart>(`/api/part?conv=${encodeURIComponent(conv)}&id=${encodeURIComponent(p.id)}`).then((r: any) => (r.error ? setErr(r.error) : setFull(r))).catch((e) => setErr(e.message));
  }, [open, p.status, p.nlog]);
  const d = full || p;
  return (
    <div class={`tool ${p.status} ${open ? "open" : ""}`}>
      <button class="t-h" onClick={() => setOpen(!open)} aria-expanded={open}>
        {p.status === "running" ? <span class="orb" /> : <span class={`ico ${p.status}`}>{STATUS_ICO[p.status] || "•"}</span>}
        <span class="t-n">{p.name}</span>
        <span class="t-d">{p.detail}</span>
        {p.sub ? <span class="t-sub">{p.sub} passos{p.status === "running" && p.subLast ? ` · ${p.subLast}` : ""}</span> : null}
        <span class="chev" />
      </button>
      {open && (
        <div class="t-b">
          {err && <p class="muted">{err}</p>}
          {!full && !err && <p class="muted">carregando…</p>}
          {d.input && <pre class="t-in">{d.input}</pre>}
          {d.log?.length ? <SubLog log={d.log} /> : null}
          {d.result && <pre class={`t-res ${p.status}`}>{d.result}</pre>}
        </div>
      )}
    </div>
  );
}

function SubLog({ log }: { log: LogEntry[] }) {
  return (
    <div class="sublog">
      {log.map((e, i) => e.t === "text" ? <div key={i} class="subtext md" dangerouslySetInnerHTML={{ __html: md(e.text) }} />
        : <details key={e.id} class={`tool mini ${e.status}`}><summary><span class={`ico ${e.status}`}>{STATUS_ICO[e.status] || "•"}</span><span class="t-n">{e.name}</span><span class="t-d">{e.detail}</span></summary>
            {e.input && <pre class="t-in">{e.input}</pre>}{e.result && <pre class="t-res">{e.result}</pre>}</details>)}
    </div>
  );
}

// --- blocos embutidos: carregam ao aparecer na tela; painéis vivos saem da memória ao rolar para longe ---------
export const PAINEIS: Record<string, { titulo: string; src: string }> = {
  fila: { titulo: "Fila de respostas", src: "/fila/" }, tarefas: { titulo: "Tarefas", src: "/eu/" },
  metas: { titulo: "Metas", src: "/metas/" },
};
function useVisible(keep: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [vis, setVis] = useState(false);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setVis(true); if (keep) io.disconnect(); } else if (!keep) setVis(false); }, { rootMargin: "400px 0px" });
    io.observe(el); return () => io.disconnect();
  }, []);
  return [ref, vis] as const;
}

function Painel({ nome }: { nome: string }) {
  const pn = PAINEIS[nome];
  const [ref, vis] = useVisible(false);
  if (!pn) return <div class="emb"><div class="emb-h"><b>Painel desconhecido: {nome}</b></div></div>;
  return (
    <div class="emb" ref={ref}>
      <div class="emb-h"><Icon n="send" size={15} /><b>{pn.titulo}</b><span class="sp" /><Button size="sm" variant="ghost" icon="ext" href={pn.src} target="_blank">Abrir</Button></div>
      <div class="emb-b panel">{vis ? <iframe src={pn.src} title={pn.titulo} loading="lazy" /> : <div class="muted pad">{pn.titulo}</div>}</div>
    </div>
  );
}

const TEXT_EXT = /\.(txt|md|markdown|json|js|mjs|cjs|ts|tsx|jsx|py|go|rs|sh|yml|yaml|toml|ini|conf|cfg|log|csv|tsv|sql|html?|css|xml|c|h|cpp|java|rb|php|lua|service)$/i;
function Arquivo({ path }: { path: string }) {
  const [ref, vis] = useVisible(true);
  const src = `/api/file?path=${encodeURIComponent(path)}`;
  const ext = (path.match(/\.[^./]+$/)?.[0] || "").toLowerCase();
  return (
    <div class="emb" ref={ref}>
      <div class="emb-h"><Icon n="doc" size={15} /><b>{base(path)}</b><span class="muted mono path">{tilde(path.slice(0, path.lastIndexOf("/")) || "/")}</span><span class="sp" />
        <Button size="sm" variant="ghost" icon="down" href={`${src}&dl=1`}>Baixar</Button><Button size="sm" variant="ghost" icon="ext" href={src} target="_blank">Abrir</Button></div>
      <div class="emb-b">{vis ? <Preview path={path} src={src} ext={ext} /> : <div class="muted pad">carregando prévia…</div>}</div>
    </div>
  );
}

function Preview({ path, src, ext }: { path: string; src: string; ext: string }) {
  const [state, setState] = useState<{ kind: string; text?: string; msg?: string } | null>(null);
  useEffect(() => {
    if (/\.(png|jpe?g|gif|webp|svg)$/.test(ext)) return setState({ kind: "img" });
    if (/\.(mp4|webm|mov)$/.test(ext)) return setState({ kind: "video" });
    if (/\.(mp3|ogg|oga|opus|wav|m4a)$/.test(ext)) return setState({ kind: "audio" });
    if (ext === ".pdf") return setState({ kind: "pdf" });
    (async () => {
      const info = await getJSON<any>(`/api/fs?path=${encodeURIComponent(path)}`).catch(() => ({ error: "não encontrado" }));
      if (info.error) return setState({ kind: "msg", msg: info.error });
      if (!(TEXT_EXT.test(path) || !ext || info.size < 512e3)) return setState({ kind: "msg", msg: `Sem pré-visualização (${fmtSize(info.size)}).` });
      if (info.size > 3e6) return setState({ kind: "msg", msg: `Arquivo grande (${fmtSize(info.size)}). Baixe para ver.` });
      const text = await (await fetch(src + "&text")).text();
      if (/�|\u0000/.test(text.slice(0, 2000))) return setState({ kind: "msg", msg: `Arquivo binário (${fmtSize(info.size)}).` });
      setState({ kind: /\.(md|markdown)$/.test(ext) ? "md" : "text", text });
    })();
  }, [path]);
  if (!state) return <div class="muted pad">carregando prévia…</div>;
  switch (state.kind) {
    case "img": return <img src={src} alt={base(path)} loading="lazy" />;
    case "video": return <video src={src} controls preload="metadata" />;
    case "audio": return <audio src={src} controls preload="metadata" />;
    case "pdf": return <iframe class="pdf" src={src} title={base(path)} loading="lazy" />;
    case "md": return <div class="md pad" dangerouslySetInnerHTML={{ __html: md(state.text!) }} />;
    case "text": return <pre class="file">{state.text}</pre>;
    default: return <div class="muted pad">{state.msg}</div>;
  }
}

// --- ```escolha: checklist de decisões que vira a resposta ----------------------------------------
function Escolha({ spec, raw }: { spec: any; raw: string }) {
  const { send, fill } = useContext(ComposerCtx);
  const itens: any[] = spec.itens || [];
  const [sel, setSel] = useState<number[][]>(() => itens.map((it) => (it.multi ? [].concat(it.padrao ?? []) : [it.padrao ?? 0])));
  const [outro, setOutro] = useState<string[]>(() => itens.map(() => ""));
  const [sent, setSent] = useState(false);
  const compose = () => itens.map((it, n) => `${it.id || `Q${n + 1}`}: ${[...sel[n].map((v) => it.opcoes?.[v]), outro[n].trim()].filter(Boolean).join("; ") || "(sem resposta)"}`).join("\n");
  const toggle = (n: number, j: number, multi: boolean) => setSel(sel.map((s, i) => (i !== n ? s : multi ? (s.includes(j) ? s.filter((x) => x !== j) : [...s, j]) : [j])));
  return (
    <form class="escolha" data-k={raw.length} onSubmit={(e) => { e.preventDefault(); setSent(true); send(compose()); }}>
      {spec.titulo && <b class="esc-t">{spec.titulo}</b>}
      {itens.map((it, n) => (
        <fieldset key={n}>
          <legend><span class="mono">{it.id || `Q${n + 1}`}</span> {it.pergunta}</legend>
          {(it.opcoes || []).map((o: string, j: number) => (
            <label key={j} class={sel[n].includes(j) ? "on" : ""}><input type={it.multi ? "checkbox" : "radio"} name={`q${n}`} checked={sel[n].includes(j)} onChange={() => toggle(n, j, !!it.multi)} /> {o}</label>
          ))}
          <input type="text" class="outro" placeholder="Outro / observação" value={outro[n]} onInput={(e) => setOutro(outro.map((x, i) => (i === n ? e.currentTarget.value : x)))} />
        </fieldset>
      ))}
      <div class="esc-acts"><Button type="submit" variant="solid" tone="primary" icon={sent ? "check" : "send"} disabled={sent}>{sent ? "Enviado" : "Enviar"}</Button><Button onClick={() => fill(compose())}>Editar antes</Button></div>
    </form>
  );
}
