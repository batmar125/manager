import { Fragment } from "preact";
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { getJSON, api, base, tilde, size as fmtSize, ago, HOME } from "../lib/api";
import { catalog, ensureCatalog } from "../lib/catalog";
import { md } from "../lib/md";
import { viewArg, go, openConv, toast, activeId } from "../lib/store";
import { ViewHeader } from "./ViewHeader";
import { Icon } from "./Icon";
import { Button, IconButton, ListItem, SearchField, EmptyState, Skeleton, Spinner, Toolbar, Sheet, MenuItem } from "../ui";
import "./Files.css";

// Navegador de arquivos do PC: migalhas, filtro, ocultos, ordenação, prévia ao lado (desktop) ou em tela própria (celular),
// enviar (botão ou arrastar), baixar, abrir no PC, conversa/terminal aqui e "perguntar sobre" (@caminho no rascunho).

type Entry = { name: string; dir: boolean; size: number; mtime: number; link?: boolean; broken?: boolean };
type Listing = { path: string; parent: string | null; entries: Entry[]; error?: string };
type Sort = "name" | "mtime" | "size";

const workspace = () => catalog.value?.workspace || "~/workspace";
const PAGE = 300;
const TEXT_EXT = /\.(txt|md|markdown|json|jsonl|js|mjs|cjs|ts|tsx|jsx|py|go|rs|sh|bash|zsh|yml|yaml|toml|ini|conf|cfg|env|log|csv|tsv|sql|html?|css|scss|xml|c|h|cpp|hpp|java|kt|rb|php|lua|vue|svelte|dockerfile|gitignore|service|lock|prisma|vcf|ics|srt|vtt)$/i;

const X: Record<string, string> = {
  at: "M12 8.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7zM15.5 12v1.3a2.4 2.4 0 0 0 4.8 0V12a8.3 8.3 0 1 0-3.3 6.6",
  upload: "M12 16V5M7 9.5l5-4.5 5 4.5M4.5 19.5h15", eye: "M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12zM12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5z",
  edit: "M4 20h4L19 9l-4-4L4 16zM14 6l4 4", refresh: "M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4.5H15", code: "M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5",
  img: "M4 5h16v14H4zM4 16l5-5 4 4 2.5-2.5L20 17M15.5 8.5h.01", play: "M7 5v14l11-7z", file: "M6 3h8l4 4v14H6zM14 3v4h4",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  sort: "M7 4v16M4 17l3 3 3-3M13 6h8M13 12h6M13 18h4",
};
const Ic = ({ n, size = 18 }: { n: string; size?: number }) =>
  X[n] ? <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={X[n]} /></svg> : <Icon n={n} size={size} />;

const extOf = (p: string) => (p.match(/\.[^./]+$/)?.[0] || "").toLowerCase();
const join = (dir: string, name: string) => (dir === "/" ? "" : dir) + "/" + name;
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const expandTilde = (p: string) => p.replace(/^~(?=$|\/)/, HOME).replace(/\/+$/, "") || "/";
const fileSrc = (p: string) => `/api/file?path=${encodeURIComponent(p)}`;
const kindOf = (name: string) => {
  const e = extOf(name);
  return /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/.test(e) ? "img" : /\.(mp4|webm|mov|mp3|ogg|oga|opus|wav|m4a)$/.test(e) ? "play" : "file";
};

const when = (t: number) => Date.now() - t < 30 * 864e5 ? ago(t) : new Date(t).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" });
const cache = new Map<string, Listing>();
const narrowMq = matchMedia("(max-width: 860px)");
function useNarrow() {
  const [n, setN] = useState(narrowMq.matches);
  useEffect(() => { const f = () => setN(narrowMq.matches); narrowMq.addEventListener("change", f); return () => narrowMq.removeEventListener("change", f); }, []);
  return n;
}

// Ponte até os ícones de X irem para o Icon.tsx: mesma marcação de IconButton/Button do kit, com o ícone local.
// Quando o ícone existir no Icon.tsx, troque KIconButton → IconButton e KButton → Button (mesmas props).
function KIconButton({ icon, label, active, size = "md", onClick }: { icon: string; label: string; active?: boolean; size?: "sm" | "md"; onClick: () => void }) {
  if (!X[icon]) return <IconButton icon={icon} label={label} active={active} size={size} onClick={onClick} />;
  return (
    <button type="button" class={`u-ib u-t-neutral u-${size}${active ? " u-on" : ""}`} aria-label={label} title={label} aria-pressed={active ?? undefined} onClick={onClick}>
      <Ic n={icon} size={size === "sm" ? 15 : 18} />
    </button>
  );
}
function KButton({ icon, children, onClick, busy }: { icon: string; children: ComponentChildren; onClick: () => void; busy?: boolean }) {
  if (!X[icon]) return <Button size="sm" icon={icon} busy={busy} onClick={onClick}>{children}</Button>;
  return (
    <button type="button" class={`u-btn u-outline u-t-neutral u-sm${busy ? " u-busy" : ""}`} disabled={busy} aria-busy={busy || undefined} onClick={onClick}>
      {busy ? <span class="u-spin" aria-hidden="true" /> : <Ic n={icon} size={14} />}<span>{children}</span>
    </button>
  );
}
const SORTS: { value: Sort; label: string }[] = [{ value: "name", label: "Nome" }, { value: "mtime", label: "Recentes" }, { value: "size", label: "Tamanho" }];
function download(path: string) {
  const a = document.createElement("a"); a.href = fileSrc(path) + "&dl=1"; a.download = base(path); document.body.appendChild(a); a.click(); a.remove();
}

export async function askAbout(path: string) {
  const key = `v3.draft.${activeId.value || "new"}`;
  const cur = localStorage.getItem(key) || "";
  localStorage.setItem(key, cur + (cur && !/\s$/.test(cur) ? " " : "") + "@" + path + " ");
  go("chat");
}
async function openOnPc(path: string, app?: string) {
  try { await api("/api/open", { path, app }); toast(app === "code" ? "Aberto no VS Code" : "Aberto no PC"); } catch { toast("Não consegui abrir no PC"); }
}
function convHere(path: string) { localStorage.setItem("v3.cwd", path); openConv(null); }
async function termHere(path: string) {
  try { const t = await (await api("/api/term/new", { cwd: path })).json(); go("term", t.id); } catch { toast("Não consegui abrir o terminal"); }
}

export default function Files() {
  const [path, setPath] = useState(() => expandTilde(viewArg.peek() || localStorage.getItem("v3.fsPath") || workspace()));
  const [hidden, setHidden] = useState(() => localStorage.getItem("v3.fsHidden") === "1");
  const [sort, setSort] = useState<Sort>(() => (localStorage.getItem("v3.fsSort") as Sort) || "name");
  const [data, setData] = useState<Listing | null>(() => cache.get(path + "|" + hidden) || null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [sel, setSel] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [drag, setDrag] = useState(false);
  const [upload, setUpload] = useState<string | null>(null);
  const [sortOpen, setSortOpen] = useState(false);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  const fileIn = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dragDepth = useRef(0);
  const pathIn = useRef<HTMLInputElement>(null);
  const segsRef = useRef<HTMLDivElement>(null);
  const sortRef = useRef<HTMLSpanElement>(null);
  useEffect(() => { const el = segsRef.current; if (el) el.scrollLeft = el.scrollWidth; }, [path, editing]);
  useEffect(() => { ensureCatalog(); }, []); // traz a pasta pessoal real do servidor (HOME)
  useEffect(() => { if (editing) { pathIn.current?.focus(); pathIn.current?.select(); } }, [editing]);

  // Abrir com caminho vindo de outra tela (go("files", caminho)); se for arquivo, abre a pasta e a prévia.
  useEffect(() => {
    const a = viewArg.value;
    if (!a) return;
    const p = expandTilde(a);
    getJSON<any>(`/api/fs?path=${encodeURIComponent(p)}`).then((info) => {
      if (info?.file) { setPath(info.parent); setSel(info.path); } else setPath(p);
    }).catch(() => setPath(p));
  }, [viewArg.value]);

  useEffect(() => {
    localStorage.setItem("v3.fsPath", path);
    const key = path + "|" + hidden;
    const my = ++seq.current;
    const hit = cache.get(key);
    setData(hit || null); setLoading(true); setLimit(PAGE);
    getJSON<Listing>(`/api/fs?path=${encodeURIComponent(path)}${hidden ? "&hidden=1" : ""}`)
      .then((d) => { if (my !== seq.current) return; if (!d.error) cache.set(key, d); setData(d.entries ? d : { path, parent: null, entries: [], error: d.error || "não consegui ler a pasta" }); })
      .catch((e) => { if (my === seq.current) setData({ path, parent: null, entries: [], error: String(e.message || e) }); })
      .finally(() => { if (my === seq.current) setLoading(false); });
    if (cache.size > 80) cache.delete(cache.keys().next().value!);
  }, [path, hidden, tick]);

  const nav = (p: string) => { setFilter(""); setEditing(false); if (p !== path) setPath(p); listRef.current?.scrollTo(0, 0); };
  const refresh = () => { cache.delete(path + "|" + hidden); setTick((t) => t + 1); };
  const toggleHidden = () => { const h = !hidden; setHidden(h); localStorage.setItem("v3.fsHidden", h ? "1" : "0"); };
  const pickSort = (s: Sort) => { setSort(s); localStorage.setItem("v3.fsSort", s); setSortOpen(false); };

  const entries = useMemo(() => {
    let es = data?.entries || [];
    if (filter) { const q = norm(filter); es = es.filter((e) => norm(e.name).includes(q)); }
    if (sort !== "name") {
      es = [...es].sort((a, b) => (Number(b.dir) - Number(a.dir)) || (sort === "mtime" ? b.mtime - a.mtime : b.size - a.size));
    }
    return es;
  }, [data, filter, sort]);

  async function sendFiles(files: FileList | File[]) {
    const list = Array.from(files); if (!list.length) return;
    const dir = path; let ok = 0;
    for (const [i, f] of list.entries()) {
      setUpload(`Enviando ${i + 1}/${list.length}: ${f.name}`);
      try {
        const r = await fetch(`/api/upload?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(f.name)}`, { method: "POST", body: f });
        if (r.status === 401) { location.reload(); return; }
        if (r.ok) ok++;
      } catch {}
    }
    setUpload(null);
    toast(ok === list.length ? `${ok} arquivo${ok > 1 ? "s" : ""} enviado${ok > 1 ? "s" : ""}` : `Enviados ${ok} de ${list.length}`);
    cache.delete(dir + "|" + hidden); if (dir === path) setTick((t) => t + 1);
  }

  const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
  const dnd = {
    onDragEnter: (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current++; setDrag(true); },
    onDragOver: (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer!.dropEffect = "copy"; } },
    onDragLeave: () => { if (--dragDepth.current <= 0) { dragDepth.current = 0; setDrag(false); } },
    onDrop: (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current = 0; setDrag(false); sendFiles(e.dataTransfer!.files); },
  };

  function onListKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const rows = Array.from(listRef.current!.querySelectorAll<HTMLElement>(".u-li"));
      const i = rows.indexOf(t.closest(".u-li") as HTMLElement);
      const n = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
      if (n) { e.preventDefault(); n.focus(); }
    } else if (e.key === "Backspace" && t.tagName !== "INPUT" && data?.parent) { e.preventDefault(); nav(data.parent); }
  }

  const segs = path.split("/").filter(Boolean);
  const shown = entries.slice(0, limit);
  const nDirs = (data?.entries || []).filter((e) => e.dir).length, nFiles = (data?.entries.length || 0) - nDirs;

  return (
    <section class={`conv fx${sel ? " has-sel" : ""}`} {...dnd}>
      <ViewHeader title="Arquivos" sub={tilde(path)}>
        <KIconButton icon="eye" label={hidden ? "Esconder ocultos" : "Mostrar ocultos"} active={hidden} onClick={toggleHidden} />
        <IconButton icon="refresh" label="Recarregar pasta" onClick={refresh} />
      </ViewHeader>

      <div class="fx-body">
        <div class="fx-side">
          <nav class="fx-crumbs" aria-label="Caminho">
            {editing ? (
              <form class="fx-pathform" onSubmit={(e) => { e.preventDefault(); const v = (e.currentTarget.elements.namedItem("p") as HTMLInputElement).value.trim(); if (v) nav(expandTilde(v)); }}>
                <input name="p" class="fx-path mono" defaultValue={tilde(path)} spellcheck={false} autocapitalize="off" autocomplete="off" aria-label="Ir para o caminho"
                  ref={pathIn}
                  onKeyDown={(e) => e.key === "Escape" && setEditing(false)} onBlur={() => setEditing(false)} />
              </form>
            ) : (
              <>
                <div class="fx-segs" ref={segsRef}>
                  <Button variant="ghost" size="sm" onClick={() => nav("/")} title="/">/</Button>
                  {segs.map((s, i) => {
                    const p = "/" + segs.slice(0, i + 1).join("/");
                    return <Fragment key={p}>{i > 0 && <span class="muted" aria-hidden="true">/</span>}<Button variant="ghost" size="sm" onClick={() => nav(p)} aria-current={i === segs.length - 1 ? "page" : undefined}>{p === HOME ? "~" : s}</Button></Fragment>;
                  })}
                </div>
                <KIconButton icon="edit" label="Digitar caminho" size="sm" onClick={() => setEditing(true)} />
              </>
            )}
          </nav>

          <Toolbar>
            <Button size="sm" icon="chat" onClick={() => convHere(path)}>Conversa aqui</Button>
            <Button size="sm" icon="term" onClick={() => termHere(path)}>Terminal aqui</Button>
            <KButton icon="upload" busy={!!upload} onClick={() => fileIn.current?.click()}>Enviar</KButton>
            <KButton icon="at" onClick={() => askAbout(path)}>Perguntar</KButton>
            <Button size="sm" icon="ext" onClick={() => openOnPc(path, "folder")}>Abrir no PC</Button>
            <KButton icon="code" onClick={() => openOnPc(path, "code")}>VS Code</KButton>
            <input ref={fileIn} type="file" multiple hidden onChange={(e) => { const f = e.currentTarget.files; if (f) sendFiles(f); e.currentTarget.value = ""; }} />
          </Toolbar>

          <div class="fx-filter">
            <SearchField value={filter} placeholder={`Filtrar ${data ? data.entries.length : ""} itens`}
              onInput={(v) => { setFilter(v); setLimit(PAGE); }}
              onEnter={() => { if (entries[0]) { const p = join(path, entries[0].name); entries[0].dir ? nav(p) : setSel(p); } }}
              trailing={<span ref={sortRef}><KIconButton icon="sort" size="sm" label={`Ordenar: ${SORTS.find((s) => s.value === sort)!.label}`} active={sort !== "name"} onClick={() => setSortOpen(true)} /></span>} />
          </div>
          <Sheet open={sortOpen} onClose={() => setSortOpen(false)} title="Ordenar por" anchor={sortRef}>
            {SORTS.map((s) => <MenuItem key={s.value} checked={sort === s.value} onClick={() => pickSort(s.value)}>{s.label}</MenuItem>)}
          </Sheet>
          {upload && <div class="fx-up" role="status"><Spinner /><span>{upload}</span></div>}

          <div class="fx-list" ref={listRef} onKeyDown={onListKey} aria-busy={loading}>
            {data?.parent && !filter && (
              <ListItem leading={<span class="fx-ico d"><Icon n="back" size={16} /></span>} title={<span class="muted">..</span>} onClick={() => nav(data.parent!)} title_attr="Pasta acima" />
            )}
            {!data && <Skeleton rows={6} />}
            {data?.error && <EmptyState icon="folder" title="Não consegui abrir a pasta">{data.error}</EmptyState>}
            {data && !data.error && !entries.length && (filter
              ? <EmptyState icon="search" title="Nada com esse nome" action={<Button size="sm" onClick={() => setFilter("")}>Limpar filtro</Button>} />
              : <EmptyState icon="folder" title="Pasta vazia" />)}
            {shown.map((e) => {
              const p = join(path, e.name);
              return (
                <div class="fx-item" key={e.name}>
                  <ListItem active={sel === p} onClick={() => (e.dir ? nav(p) : setSel(p))} title_attr={e.name}
                    leading={<span class={`fx-ico${e.dir ? " d" : ""}`}><Ic n={e.dir ? "folder" : kindOf(e.name)} size={18} /></span>}
                    title={<>{e.name}{e.link && <span class="muted" title="link simbólico">↗</span>}</>}
                    meta={<span title={e.mtime ? new Date(e.mtime).toLocaleString("pt-BR") : undefined}>{[!e.dir && fmtSize(e.size), e.mtime && when(e.mtime)].filter(Boolean).join(" · ")}</span>} />
                  <span class="fx-acts">
                    <KIconButton icon="at" size="sm" label={`Perguntar sobre ${e.name}`} onClick={() => askAbout(p)} />
                    <IconButton icon="ext" size="sm" label={`Abrir ${e.name} no PC`} onClick={() => openOnPc(p)} />
                  </span>
                </div>
              );
            })}
            {entries.length > limit && <div class="fx-more"><Button variant="ghost" size="sm" onClick={() => setLimit(limit + PAGE * 3)}>Mostrar mais ({entries.length - limit} restantes)</Button></div>}
            {data && !data.error && <p class="fx-foot muted">{nDirs} pasta{nDirs === 1 ? "" : "s"} · {nFiles} arquivo{nFiles === 1 ? "" : "s"}{filter ? ` · ${entries.length} no filtro` : ""}</p>}
          </div>
        </div>

        <div class="fx-prev">
          {sel ? <FileView key={sel} path={sel} onClose={() => setSel(null)} /> : (
            <EmptyState icon="doc" title="Escolha um arquivo para ver a prévia">
              Arraste arquivos aqui para enviar para <b class="mono">{tilde(path)}</b>.
            </EmptyState>
          )}
        </div>
      </div>

      {drag && <div class="fx-drop" aria-hidden="true"><div><Ic n="upload" size={32} /><b>Soltar para enviar</b><span class="mono">{tilde(path)}</span></div></div>}
    </section>
  );
}

function FileView({ path, onClose }: { path: string; onClose: () => void }) {
  const narrow = useNarrow();
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !(e.target as HTMLElement).closest("input,textarea")) onClose(); };
    addEventListener("keydown", k); return () => removeEventListener("keydown", k);
  }, []);
  // No celular a prévia vira uma tela: o botão "voltar" do aparelho fecha a prévia em vez de sair do app.
  useEffect(() => {
    if (!narrowMq.matches) return;
    history.pushState({ fxPrev: 1 }, "");
    let popped = false;
    const pop = () => { popped = true; onClose(); };
    addEventListener("popstate", pop);
    return () => { removeEventListener("popstate", pop); if (!popped && history.state?.fxPrev) history.back(); };
  }, []);
  // Desktop: cabeçalho da prévia com fechar; celular: é a tela inteira, com voltar (o cabeçalho "Arquivos" some).
  return (
    <div class="fx-view">
      <ViewHeader title={<span title={base(path)}>{base(path)}</span>} sub={<span class="mono">{tilde(path.slice(0, path.lastIndexOf("/")) || "/")}</span>}
        back={narrow ? onClose : undefined} close={false}>
        <KIconButton icon="at" label="Perguntar sobre (citar na conversa)" onClick={() => askAbout(path)} />
        <IconButton icon="down" label="Baixar" onClick={() => download(path)} />
        <IconButton icon="ext" label="Abrir no PC" onClick={() => openOnPc(path)} />
        {!narrow && <IconButton icon="x" label="Fechar prévia" onClick={onClose} />}
      </ViewHeader>
      <div class="fx-vb"><Preview path={path} /></div>
    </div>
  );
}

const MAX_TEXT = 400e3;
function Preview({ path }: { path: string }) {
  const [st, setSt] = useState<{ kind: string; text?: string; msg?: string; cut?: boolean } | null>(null);
  const src = fileSrc(path), ext = extOf(path);
  useEffect(() => {
    const ctl = new AbortController();
    if (/\.(png|jpe?g|gif|webp|svg|avif|bmp)$/.test(ext)) { setSt({ kind: "img" }); return; }
    if (/\.(mp4|webm|mov)$/.test(ext)) { setSt({ kind: "video" }); return; }
    if (/\.(mp3|ogg|oga|opus|wav|m4a)$/.test(ext)) { setSt({ kind: "audio" }); return; }
    if (ext === ".pdf") { setSt({ kind: "pdf" }); return; }
    (async () => {
      const info = await getJSON<any>(`/api/fs?path=${encodeURIComponent(path)}`).catch(() => ({ error: "não encontrado" }));
      if (ctl.signal.aborted) return;
      if (info.error) return setSt({ kind: "msg", msg: info.error });
      if (!(TEXT_EXT.test(path) || !ext || info.size < 512e3)) return setSt({ kind: "msg", msg: `Sem pré-visualização (${fmtSize(info.size)}). Baixe ou abra no PC.` });
      if (info.size > 3e6) return setSt({ kind: "msg", msg: `Arquivo grande (${fmtSize(info.size)}). Baixe ou abra no PC.` });
      const r = await fetch(src + "&text", { signal: ctl.signal });
      let text = await r.text();
      if (/�|\u0000/.test(text.slice(0, 2000))) return setSt({ kind: "msg", msg: `Arquivo binário (${fmtSize(info.size)}). Baixe ou abra no PC.` });
      const cut = text.length > MAX_TEXT; if (cut) text = text.slice(0, MAX_TEXT);
      setSt({ kind: /\.(md|markdown)$/.test(ext) ? "md" : "text", text, cut });
    })().catch(() => {});
    return () => ctl.abort();
  }, [path]);
  if (!st) return <Skeleton rows={2} />;
  switch (st.kind) {
    case "img": return <div class="fx-media"><img src={src} alt={base(path)} decoding="async" /></div>;
    case "video": return <div class="fx-media"><video src={src} controls preload="metadata" /></div>;
    case "audio": return <div class="fx-media"><audio src={src} controls preload="metadata" /></div>;
    case "pdf": return <iframe class="fx-pdf" src={src} title={base(path)} />;
    case "md": return <div class="md fx-md" dangerouslySetInnerHTML={{ __html: md(st.text!) }} />;
    case "text": return <><pre class="fx-text">{st.text}</pre>{st.cut && <p class="muted pad">Mostrando os primeiros 400 mil caracteres. Baixe para ver tudo.</p>}</>;
    default: return <EmptyState icon="doc" title="Sem prévia" action={<Button size="sm" icon="down" onClick={() => download(path)}>Baixar</Button>}>{st.msg}</EmptyState>;
  }
}
