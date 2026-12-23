import { useSignal, useSignalEffect } from "@preact/signals";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { convState, metaOf, activeId, openConv, toast, view, convs, go } from "../lib/store";
import { api, post, tilde, dur, base } from "../lib/api";
import { catalog, ensureCatalog, catalogLoading, modelName, effortName, EFFORTS, expandHome, fsList, home, pendingInsert } from "../lib/catalog";
import { enablePush } from "../lib/push";
import { Message, ComposerCtx } from "./Message";
import { Icon } from "./Icon";
import { useAutocomplete } from "./Autocomplete";
import { openPalette } from "./Palette";
import { ViewHeader } from "./ViewHeader";
import { Button, IconButton, Chip, Segmented, Section, Skeleton, Spinner, Sheet, MenuItem, MenuDivider } from "../ui";
import type { ConvMeta } from "../lib/types";
import "./convview.css";
import { ls, media } from "../lib/env";

export function ConvView() {
  const id = activeId.value;
  return <section class="conv" key={id || "new"}>{id ? <Existing id={id} /> : <NewConv />}</section>;
}

type Settings = { cwd: string; model: string | null; effort: string | null };
type Patch = Partial<Settings>;
const DRAFT = "v3.newdraft";
function loadDraft(): Settings {
  let d: Partial<Settings> = {};
  try { d = JSON.parse(ls.get(DRAFT) || "{}"); } catch {}
  return { cwd: d.cwd || ls.get("v3.cwd") || catalog.value?.root || "~", model: d.model || null, effort: d.effort || null };
}

function NewConv() {
  // Modelo, esforço e pasta da conversa nova ficam num rascunho e vão junto com a 1ª mensagem.
  // Começa no padrão (igual ao HTML do servidor) e aplica o rascunho salvo depois de montar.
  const draft = useSignal<Settings>({ cwd: "~", model: null, effort: null });
  useEffect(() => { draft.value = loadDraft(); }, []);
  const change = (p: Patch) => {
    draft.value = { ...draft.value, ...p };
    ls.set(DRAFT, JSON.stringify(draft.value));
    if (p.cwd) ls.set("v3.cwd", p.cwd);
  };
  const send = async (text: string) => {
    const { cwd, model, effort } = draft.value;
    const r = await api("/api/chat", { text, cwd, ...(model ? { model } : {}), ...(effort ? { effort } : {}) });
    if (!r.ok) { toast("Não foi possível enviar"); return false; }
    const { conv } = await r.json(); openConv(conv); return true;
  };
  const d = draft.value;
  return (
    <ComposerCtx.Provider value={{ conv: null, send, fill: () => {} }}>
      <Header meta={null} />
      <div class="scroller"><div class="empty">
        <h2>O que você precisa?</h2>
        <p class="muted nc-hint">Em <b class="mono">{tilde(d.cwd)}</b> com <b>{modelName(d.model)}</b>{d.effort ? <> · esforço <b>{effortName(d.effort)}</b></> : null}. A pasta fica fixa depois da primeira mensagem.</p>
        <p class="muted nc-keys"><kbd>/</kbd> skills · <kbd>@</kbd> arquivos · <kbd>Ctrl K</kbd> busca tudo</p>
      </div></div>
      <Composer convId={null} running={false} queue={[]} onSend={send} settings={d} locked={false} onSettings={change} />
    </ComposerCtx.Provider>
  );
}

function Existing({ id }: { id: string }) {
  const st = convState(id);
  const meta = metaOf(id);
  const msgs = st.messages.value;
  const scroller = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [showDown, setShowDown] = useState(false);
  const anchor = useRef<number | null>(null); // altura antes de carregar mensagens antigas
  const composerRef = useRef<{ fill: (t: string) => void }>(null);

  const send = async (text: string) => {
    follow.current = true;
    const r = await api("/api/chat", { conv: id, text });
    if (!r.ok) { toast("Não foi possível enviar"); return false; }
    return true;
  };

  // Rola até o fim ao abrir e enquanto estiver acompanhando; mantém a posição ao inserir antigas no topo.
  useLayoutEffect(() => {
    const el = scroller.current; if (!el) return;
    if (anchor.current != null) { el.scrollTop += el.scrollHeight - anchor.current; anchor.current = null; return; }
    if (follow.current) el.scrollTop = el.scrollHeight;
  }, [msgs]);

  // Conteúdo que cresce depois de desenhado (markdown, imagens, prévias de arquivo) também mantém o fim à vista.
  useEffect(() => {
    const el = scroller.current, th = el?.firstElementChild; if (!el || !th) return;
    const ro = new ResizeObserver(() => { if (follow.current && anchor.current == null) el.scrollTop = el.scrollHeight; });
    ro.observe(th); return () => ro.disconnect();
  }, []);

  // Sentinela no topo: carrega a página anterior.
  useEffect(() => {
    const el = top.current; if (!el) return;
    const io = new IntersectionObserver(async ([e]) => {
      if (!e.isIntersecting || !st.loaded.value || st.offset.value <= 0) return;
      anchor.current = scroller.current!.scrollHeight;
      if (!(await st.loadOlder())) anchor.current = null;
    }, { root: scroller.current, rootMargin: "600px 0px 0px 0px" });
    io.observe(el); return () => io.disconnect();
  }, [st]);

  const onScroll = () => {
    const el = scroller.current!; const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    follow.current = near; if (showDown === near) setShowDown(!near);
  };
  const running = !!meta?.running;

  return (
    <ComposerCtx.Provider value={{ conv: id, send: (t) => void send(t), fill: (t) => composerRef.current?.fill(t) }}>
      <Header meta={meta} />
      <div class="scroller" ref={scroller} onScroll={onScroll}>
        <div class="thread">
          <div ref={top} class="top-sentinel">{st.offset.value > 0 ? (st.loading.value ? "carregando anteriores…" : `${st.offset.value} mensagens anteriores`) : st.loaded.value ? "início da conversa" : ""}</div>
          {st.error.value && <p class="muted pad">Erro: {st.error.value} <Button size="sm" onClick={() => st.load()}>tentar de novo</Button></p>}
          {!st.loaded.value && !st.error.value && <Skeleton rows={3} />}
          {msgs.map((m, i) => <Message key={st.offset.value + i} m={m} live={running && i === msgs.length - 1} />)}
          {meta?.goal && <div class="goal pending sticky-goal"><Icon n="target" size={15} /><span><b>Objetivo</b> · {meta.goal.condition} <span class="muted">({meta.goal.iterations} verificações)</span></span></div>}
        </div>
      </div>
      {showDown && <Button variant="solid" size="sm" icon="down" class="cv-follow" onClick={() => { follow.current = true; scroller.current!.scrollTo({ top: scroller.current!.scrollHeight, behavior: "smooth" }); }}>{running ? "acompanhar" : "fim"}</Button>}
      <Composer convId={id} running={running} queue={st.queue.value} onSend={send} handle={composerRef} startedAt={meta?.startedAt} activity={meta?.activity}
        settings={{ cwd: meta?.cwd || "", model: meta?.model || null, effort: meta?.effort || null }} locked={!!meta?.started} onSettings={(p) => saveSettings(id, p)} />
    </ComposerCtx.Provider>
  );
}

// Ajuste de conversa existente: aplica na hora na lista (o evento "meta" do servidor confirma).
async function saveSettings(conv: string, patch: Record<string, unknown>) {
  const r = await api("/api/settings", { conv, ...patch });
  if (r.status === 409) { toast("Pare a conversa antes de arquivar"); return r; }
  if (!r.ok) { toast("Não foi possível salvar"); return r; }
  const j = await r.clone().json().catch(() => null);
  const upd = j?.conv && typeof j.conv === "object" ? j.conv : patch;
  convs.value = convs.value.map((c) => (c.id === conv ? { ...c, ...upd } : c));
  return r;
}

// --- cabeçalho com menu de ações ---------------------------------------------------------------
function Header({ meta }: { meta: ConvMeta | null }) {
  const [menu, setMenu] = useState(false);
  const more = useRef<HTMLSpanElement>(null);
  const close = () => setMenu(false);
  const act = async (patch: Record<string, unknown>) => { await saveSettings(meta!.id, patch); close(); };
  const rename = () => { const t = meta && prompt("Novo título", meta.title); if (t) act({ title: t }); else close(); };
  const push = async () => {
    close();
    try { toast("Ativando notificações…"); await enablePush(); toast("Notificações ligadas: deve chegar um teste"); }
    catch (e: any) { toast("Não ligou: " + (e?.message || e)); }
  };
  const sub = meta ? <span class="mono">{tilde(meta.cwd)}{meta.model ? ` · ${modelName(meta.model)}` : ""}{meta.effort ? ` · ${effortName(meta.effort)}` : ""}</span> : null;
  return (
    <ViewHeader title={meta?.title || "Nova conversa"} sub={sub} close={false} onTitleDblClick={meta ? rename : undefined}>
      <IconButton icon="search" label="Buscar (conversas, skills, telas)" mobileOnly onClick={openPalette} />
      <IconButton icon="bell" label="Central" mobileOnly onClick={() => (view.value = "central")} />
      <span class="cv-anchor" ref={more}>
        <IconButton icon="more" label="Mais ações" active={menu} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)} />
      </span>
      <Sheet open={menu} onClose={close} anchor={more}>
        {meta && <>
          <MenuItem icon="pin" onClick={() => act({ pinned: !meta.pinned })}>{meta.pinned ? "Desafixar" : "Fixar no topo"}</MenuItem>
          <MenuItem icon="doc" onClick={rename}>Renomear</MenuItem>
          <MenuItem icon="plus" onClick={async () => { const r = await post<any>("/api/fork", { conv: meta.id }); close(); r.conv ? openConv(r.conv.id) : toast(r.error || "falhou"); }}>Ramificar</MenuItem>
          <MenuItem icon="copy" onClick={() => { navigator.clipboard?.writeText(meta.id); toast("ID copiado"); close(); }}>Copiar ID</MenuItem>
          <MenuDivider />
        </>}
        <MenuItem icon="bell" onClick={push}>Ativar notificações neste aparelho</MenuItem>
        {meta && <>
          <MenuDivider />
          <MenuItem icon="x" tone="danger" onClick={() => act({ archived: true }).then(() => openConv(null))}>Arquivar</MenuItem>
        </>}
      </Sheet>
    </ViewHeader>
  );
}

// --- compositor ------------------------------------------------------------------------------
// Só lida em handlers/efeitos (no servidor é sempre false).
const touch = () => media("(pointer: coarse)");
type Pop = "cwd" | "model" | null;
function Composer({ convId, running, queue, onSend, handle, startedAt, activity, settings, locked, onSettings }: {
  convId: string | null; running: boolean; queue: string[]; onSend: (t: string) => Promise<boolean>;
  handle?: { current: { fill: (t: string) => void } | null }; startedAt?: number | null; activity?: string | null;
  settings: Settings; locked: boolean; onSettings: (p: Patch) => void;
}) {
  const key = `v3.draft.${convId || "new"}`;
  const [text, setText] = useState("");
  const restored = useRef(false);
  useEffect(() => { const d = ls.get(key); if (d) setText(d); restored.current = true; }, [key]);
  const [busy, setBusy] = useState(false);
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  const [pop, setPop] = useState<Pop>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const cwdA = useRef<HTMLSpanElement>(null);
  const modelA = useRef<HTMLSpanElement>(null);
  const [, tick] = useState(0);
  const ac = useAutocomplete({ ta, cwd: () => settings.cwd || home(), setText });

  useEffect(() => { if (handle) handle.current = { fill: (t) => { setText(t); ta.current?.focus(); } }; }, [handle]);
  useEffect(() => { if (restored.current) text ? ls.set(key, text) : ls.del(key); }, [text]);
  useLayoutEffect(() => { const el = ta.current!; el.style.height = "auto"; el.style.height = Math.min(el.scrollHeight, innerHeight * 0.38) + "px"; }, [text]);
  useEffect(() => { if (!running) return; const h = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(h); }, [running]);
  useEffect(() => { if (!touch()) ta.current?.focus(); }, [convId]);
  useEffect(() => {
    // Esc para o turno, a não ser que um menu/folha, a paleta ou o autocomplete esteja aberto (eles usam o Esc).
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && running && convId && !document.querySelector(".u-sheet, .pal-scrim, .ac")) stop(); };
    addEventListener("keydown", k); return () => removeEventListener("keydown", k);
  }, [running, convId]);
  // Skill escolhida na paleta: entra no começo do campo.
  useSignalEffect(() => {
    const s = pendingInsert.value; if (!s) return;
    pendingInsert.value = null;
    const el = ta.current; const cur = el?.value || "";
    const nv = s + cur.replace(/^\/\S*\s*/, "");
    setText(nv);
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(s.length, s.length); });
  });

  const submit = async (e?: Event) => {
    e?.preventDefault();
    const t = text.trim(); if (!t || busy) return;
    ac.close();
    setBusy(true); setText("");
    if (!(await onSend(t))) setText(t);
    setBusy(false);
  };
  const stop = () => convId && api("/api/stop", { conv: convId, src: "v3" });
  const insert = (s: string) => { setText((v) => (v && !/\s$/.test(v) ? v + " " : v) + s + " "); ta.current?.focus(); };
  const upload = async (files: FileList | File[]) => {
    for (const f of files) {
      toast(`Enviando ${f.name}…`);
      const r = await fetch(`/api/upload?name=${encodeURIComponent(f.name)}`, { method: "POST", body: f });
      if (r.ok) insert("@" + (await r.json()).path); else toast(`Falhou: ${f.name}`);
    }
  };
  const mic = async () => {
    if (rec) { rec.stop(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const r = new MediaRecorder(stream); const chunks: Blob[] = [];
      r.ondataavailable = (e) => chunks.push(e.data);
      r.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop()); setRec(null); toast("Transcrevendo…");
        const res = await fetch("/api/transcribe", { method: "POST", body: new Blob(chunks, { type: r.mimeType }) });
        const j = await res.json().catch(() => ({}));
        j.text ? insert(j.text.trim()) : toast(j.error || "Falha na transcrição");
      };
      r.start(); setRec(r);
    } catch { toast("Microfone indisponível (precisa de HTTPS)"); }
  };
  const closePop = () => setPop(null);
  const modelLabel = modelName(settings.model) + (settings.effort ? ` · ${effortName(settings.effort)}` : "");

  return (
    <div class="composer-wrap"
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (e.dataTransfer?.files.length) upload(e.dataTransfer.files); }}>
      {running && <div class="livebar"><Spinner /><span class="lb-a">{activity || "trabalhando…"}</span>{startedAt && <span class="mono muted">{dur(startedAt)}</span>}</div>}
      {queue.length > 0 && (
        <div class="cv-queue" aria-label="Fila de mensagens">
          {queue.map((q, i) => (
            <span class="cv-q" key={i}>
              <Chip title={q}>{q}</Chip>
              <IconButton icon="x" size="sm" label="Tirar da fila" onClick={() => api("/api/unqueue", { conv: convId, index: i })} />
            </span>
          ))}
        </div>
      )}
      {ac.el}
      <form class={`composer ${text.trim() ? "has" : ""}`} onSubmit={submit}>
        <textarea ref={ta} rows={1} value={text} placeholder={running ? "Mande mais contexto (entra no turno ou na fila)" : "O que você precisa?  / skills · @ arquivos"} aria-label="Mensagem"
          {...ac.a11y}
          onInput={(e) => { setText(e.currentTarget.value); ac.update(); }}
          onClick={() => ac.update()}
          onKeyUp={(e) => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) ac.update(); }}
          onBlur={() => ac.close()}
          onPaste={(e) => { const fs = [...(e.clipboardData?.files || [])]; if (fs.length) { e.preventDefault(); upload(fs); } }}
          onKeyDown={(e) => {
            if (e.isComposing) return;
            if (ac.onKeyDown(e)) return;
            if (e.key === "Enter" && !e.shiftKey && !touch()) { e.preventDefault(); submit(); }
          }} />
        <div class="cv-tools">
          <IconButton icon="clip" label="Anexar arquivo" onClick={() => file.current?.click()} />
          <IconButton icon={rec ? "stop" : "mic"} label={rec ? "Parar e transcrever" : "Gravar áudio"} active={!!rec} tone={rec ? "danger" : "neutral"} onClick={mic} />
          {settings.cwd && (
            <span class="cv-anchor cv-chip" ref={cwdA}>
              <Chip icon="folder" active={pop === "cwd"} onClick={() => setPop(pop === "cwd" ? null : "cwd")}
                title={settings.cwd + (locked ? " (fixa: a sessão nasceu nesta pasta)" : " (trocar pasta)")}>{base(tilde(settings.cwd))}</Chip>
            </span>
          )}
          <span class="cv-anchor cv-chip" ref={modelA}>
            <Chip active={pop === "model"} onClick={async () => { if (pop === "model") return setPop(null); await ensureCatalog().catch(() => {}); setPop("model"); }} title="Modelo e esforço">{modelLabel}</Chip>
          </span>
          <span class="cv-sp" />
          {running && <Button size="sm" tone="danger" icon="stop" onClick={stop} title="Parar (Esc)">Parar</Button>}
          <IconButton type="submit" icon="up" label="Enviar" tone="primary" class="cv-send" disabled={!text.trim() || busy} />
        </div>
        <input ref={file} type="file" multiple hidden onChange={(e) => { const f = e.currentTarget.files; if (f) upload(f); e.currentTarget.value = ""; }} />
      </form>
      <Sheet open={pop === "cwd"} onClose={closePop} anchor={cwdA} title={locked ? "Pasta desta conversa" : "Pasta de trabalho"}>
        <CwdPick cwd={settings.cwd} locked={locked} onPick={(cwd) => { onSettings({ cwd }); closePop(); }} onClose={closePop} />
      </Sheet>
      <Sheet open={pop === "model"} onClose={closePop} anchor={modelA} title="Modelo e esforço">
        <ModelPick model={settings.model} effort={settings.effort} onChange={onSettings} onDone={closePop} />
      </Sheet>
    </div>
  );
}

function ModelPick({ model, effort, onChange, onDone }: { model: string | null; effort: string | null; onChange: (p: Patch) => void; onDone: () => void }) {
  const [more, setMore] = useState(false);
  const all = (catalog.value?.models || []).filter((m) => m.value !== "default");
  const main = all.filter((m) => !m.value.startsWith("claude-") || m.value === model);
  const rest = all.filter((m) => !main.includes(m));
  const list = [{ value: "", name: "Padrão", description: "o das configurações do Claude Code" }, ...main, ...(more ? rest : [])];
  const cur = model || "";
  return (
    <>
      <Section title="Modelo">
        {list.map((m) => (
          <MenuItem key={m.value} checked={cur === m.value} hint={m.description || undefined} onClick={() => onChange({ model: m.value || null })}>{m.name}</MenuItem>
        ))}
        {!catalog.value && <p class="muted cv-wait">{catalogLoading.value ? <><Spinner /> carregando modelos…</> : "catálogo indisponível"}</p>}
        {rest.length > 0 && <MenuItem icon={more ? "up" : "down"} onClick={() => setMore(!more)}>{more ? "Menos modelos" : `Mais modelos (${rest.length})`}</MenuItem>}
      </Section>
      <Section title="Esforço de raciocínio">
        <div class="cv-pad">
          <Segmented label="Esforço" value={effort || ""} options={EFFORTS.map(([value, label]) => ({ value, label }))} onChange={(v) => onChange({ effort: v || null })} />
        </div>
      </Section>
      <div class="cv-foot"><span class="muted">Vale a partir da próxima mensagem.</span><Button size="sm" variant="solid" tone="primary" onClick={onDone}>Pronto</Button></div>
    </>
  );
}

function CwdPick({ cwd, locked, onPick, onClose }: { cwd: string; locked: boolean; onPick: (cwd: string) => void; onClose: () => void }) {
  const [val, setVal] = useState(tilde(cwd));
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // No desktop o foco vai para o campo (a folha foca o 1º item antes); no celular fica no 1º item, sem abrir o teclado.
  useEffect(() => { if (!locked && !touch()) requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); }); }, []);
  if (locked) {
    return (
      <>
        <div class="mono cv-path">{cwd}</div>
        <p class="muted cv-note">Fica fixa: a sessão nasceu nesta pasta.</p>
        <MenuDivider />
        <MenuItem icon="folder" onClick={() => { onClose(); go("files", cwd); }}>Ver nos arquivos</MenuItem>
        <MenuItem icon="plus" onClick={() => { const d = loadDraft(); ls.set(DRAFT, JSON.stringify({ ...d, cwd })); ls.set("v3.cwd", cwd); onClose(); openConv(null); }}>Nova conversa nesta pasta</MenuItem>
        <MenuItem icon="copy" onClick={() => { navigator.clipboard?.writeText(cwd); toast("Caminho copiado"); onClose(); }}>Copiar caminho</MenuItem>
      </>
    );
  }
  const c = catalog.value;
  const recent = [...new Set(convs.value.map((x) => x.cwd).filter((x) => x && !x.includes("/qwen/sandbox/")))].slice(0, 5);
  const quick = [...new Set([cwd, ...recent, home(), c?.workspace, `${home()}/Downloads`].filter((x): x is string => !!x))].slice(0, 8);
  const go2 = async (p: string) => {
    const abs = expandHome(p.trim()).replace(/(.)\/$/, "$1");
    if (!abs.startsWith("/")) { setErr("Use um caminho absoluto ou com ~"); return; }
    const ok = await fsList(abs).catch(() => null);
    if (!ok) { setErr("Pasta não encontrada"); return; }
    onPick(abs);
  };
  return (
    <>
      {quick.map((q) => <MenuItem key={q} icon="folder" checked={q === cwd} onClick={() => onPick(q)}><span class="mono cv-mono">{tilde(q)}</span></MenuItem>)}
      <MenuDivider />
      <form class="cv-pad" onSubmit={(e) => { e.preventDefault(); go2(val); }}>
        <input ref={input} class="mono cv-in" value={val} placeholder="Outro caminho (~/…)" onInput={(e) => { setVal(e.currentTarget.value); setErr(null); }}
          spellcheck={false} autocapitalize="off" autocomplete="off" aria-label="Caminho da pasta" aria-invalid={!!err} enterkeyhint="go" />
      </form>
      {err && <p class="cv-err" role="alert">{err}</p>}
    </>
  );
}
