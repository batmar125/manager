import { signal } from "@preact/signals";
import { createPortal } from "preact/compat";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { convs, openConv, go, view, toast, type View } from "../lib/store";
import { getJSON, tilde, ago } from "../lib/api";
import { catalog, ensureCatalog, loadCatalog, pendingInsert } from "../lib/catalog";
import { Icon } from "./Icon";
import { SearchField, ListItem, Section, EmptyState, Spinner, IconButton } from "../ui";
import "./palette.css";

// Paleta de comandos (Ctrl+K / botão de busca): conversas (título na hora + busca semântica), skills, telas e ações.
export const paletteOpen = signal(false);
export function openPalette() { paletteOpen.value = true; }

type Item = { key: string; kind: string; icon: string; title: string; desc?: string; run: () => void };
type Hit = { id: string; title: string; archived?: boolean; snippet?: string; resumo?: string; keywords?: string[]; updatedAt?: number };

const SCREENS: [View, string, string][] = [["wa", "wa", "WhatsApp"], ["files", "folder", "Arquivos"], ["term", "term", "Terminal"], ["agenda", "cal", "Agenda"], ["pessoas", "people", "Pessoas"]];
const norm = (s: string) => (s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

export function Palette({ onTheme }: { onTheme: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") { e.preventDefault(); paletteOpen.value = !paletteOpen.value; }
    };
    addEventListener("keydown", k); return () => removeEventListener("keydown", k);
  }, []);
  if (!paletteOpen.value) return null;
  return createPortal(<Box onTheme={onTheme} />, document.body);
}

function Box({ onTheme }: { onTheme: () => void }) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [hits, setHits] = useState<{ q: string; res: Hit[] } | null>(null);
  const [searching, setSearching] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<Element | null>(document.activeElement);

  const close = (restore = true) => {
    paletteOpen.value = false;
    if (restore) requestAnimationFrame(() => (back.current as HTMLElement | null)?.focus?.());
  };
  useLayoutEffect(() => { input.current?.focus(); ensureCatalog(); }, []);

  // Busca semântica com atraso (o filtro por título é instantâneo).
  const t = q.trim();
  useEffect(() => {
    if (t.length < 2 || t.startsWith("/")) { setSearching(false); return; }
    setSearching(true);
    const h = setTimeout(async () => {
      try { const r = await getJSON<any>(`/api/search?q=${encodeURIComponent(t)}`); setHits({ q: t, res: r.results || [] }); } catch {}
      setSearching(false);
    }, 250);
    return () => clearTimeout(h);
  }, [t]);

  const insertSkill = (name: string) => { if (view.value !== "chat") go("chat"); pendingInsert.value = "/" + name + " "; };

  const groups = useMemo(() => {
    const nq = norm(t), skillMode = t.startsWith("/");
    const match = (...s: (string | undefined)[]) => !nq || s.some((x) => norm(x || "").includes(nq));
    const actions: Item[] = [
      { key: "a:new", kind: "ação", icon: "plus", title: "Nova conversa", run: () => openConv(null) },
      { key: "a:central", kind: "ação", icon: "bell", title: "Central", desc: "tudo o que está rodando", run: () => go("central") },
      ...SCREENS.map(([v, icon, title]) => ({ key: "v:" + v, kind: "tela", icon, title, run: () => go(v) })),
      { key: "a:theme", kind: "ação", icon: "theme", title: "Trocar tema", desc: "claro / escuro", run: onTheme },
      { key: "a:cat", kind: "ação", icon: "down", title: "Atualizar catálogo", desc: "skills, modelos, servidores", run: () => { toast("Atualizando catálogo…"); loadCatalog(true).then(() => toast("Catálogo atualizado")); } },
    ].filter((a) => !skillMode && match(a.title, a.desc, a.kind));

    const all = convs.value;
    const byTitle = !nq ? all.slice(0, 8) : all.filter((c) => match(c.title, c.cwd)).slice(0, 30);
    const seen = new Set(byTitle.map((c) => c.id));
    const conv: Item[] = skillMode ? [] : byTitle.map((c) => ({ key: "c:" + c.id, kind: "conversa", icon: c.running ? "orb" : "chat", title: c.title, desc: `${tilde(c.cwd)} · ${ago(c.updatedAt)}`, run: () => openConv(c.id) }));
    const sem: Item[] = skillMode || !hits || hits.q !== t ? [] : hits.res.filter((h) => !seen.has(h.id)).slice(0, 15).map((h) => ({
      key: "s:" + h.id, kind: "conversa", icon: "search", title: h.title,
      desc: (h.archived ? "arquivada · " : "") + (h.snippet || h.resumo || (h.keywords || []).slice(0, 6).join(", ")), run: () => openConv(h.id),
    }));

    const sq = norm(t.replace(/^\//, ""));
    const skills: Item[] = (catalog.value?.skills || [])
      .filter((s) => !sq || norm(s.name).includes(sq) || (!skillMode && norm(s.description).includes(sq)))
      .sort((a, b) => Number(!norm(a.name).includes(sq)) - Number(!norm(b.name).includes(sq)))
      .slice(0, skillMode ? 40 : nq ? 8 : 0)
      .map((s) => ({ key: "k:" + s.name, kind: "skill", icon: "doc", title: "/" + s.name, desc: s.description, run: () => insertSkill(s.name) }));

    return [
      { name: "Ações", items: actions },
      { name: nq ? "Conversas" : "Recentes", items: conv },
      { name: "Na busca por assunto", items: sem },
      { name: "Skills", items: skills },
    ].filter((g) => g.items.length);
  }, [t, hits, convs.value, catalog.value]);

  const flat = groups.flatMap((g) => g.items);
  const cur = Math.min(sel, Math.max(0, flat.length - 1));
  useEffect(() => setSel(0), [t]);
  useLayoutEffect(() => { list.current?.querySelector(`[aria-selected="true"]`)?.scrollIntoView({ block: "nearest" }); }, [cur, flat.length]);

  const run = (it: Item) => { close(false); it.run(); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
    const n = flat.length || 1;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setSel((cur + (e.key === "ArrowDown" ? 1 : -1) + n) % n); }
    else if (e.key === "PageDown" || e.key === "PageUp") { e.preventDefault(); setSel(Math.max(0, Math.min(flat.length - 1, cur + (e.key === "PageDown" ? 8 : -8)))); }
    else if (e.key === "Enter" && flat[cur]) { e.preventDefault(); run(flat[cur]); }
    else if (e.key === "Tab") e.preventDefault(); // foco fica no campo (único controle da caixa)
  };

  // O SearchField do kit não repassa atributos ARIA do combobox: aplica no elemento depois de renderizar.
  useLayoutEffect(() => {
    const el = input.current; if (!el) return;
    const a: Record<string, string> = { role: "combobox", "aria-expanded": "true", "aria-controls": "pal-list", autocomplete: "off", autocapitalize: "off", spellcheck: "false", enterkeyhint: "go" };
    for (const k in a) el.setAttribute(k, a[k]);
    flat.length ? el.setAttribute("aria-activedescendant", `pal-${cur}`) : el.removeAttribute("aria-activedescendant");
  });

  let idx = -1;
  return (
    <div class="pal-scrim" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div class="pal" role="dialog" aria-modal="true" aria-label="Buscar e executar">
        <div class="pal-in">
          <SearchField value={q} onInput={setQ} onKeyDown={onKey} inputRef={input} placeholder="Conversas, skills (/), telas, ações…"
            trailing={searching ? <span class="pal-busy" title="buscando por assunto"><Spinner /></span> : null} />
          <IconButton icon="x" label="Fechar" onClick={() => close()} />
        </div>
        <div id="pal-list" ref={list} role="listbox" aria-label="Resultados">
          {groups.map((g) => (
            <Section key={g.name} title={g.name}>
              <div role="group" aria-label={g.name}>
                {g.items.map((it) => {
                  const i = ++idx;
                  return (
                    <div key={it.key} id={`pal-${i}`} role="option" aria-selected={i === cur} class="pal-o"
                      onPointerMove={(e) => { if (e.pointerType === "mouse" && i !== cur) setSel(i); }}>
                      <ListItem active={i === cur} onClick={() => run(it)} title={it.title} subtitle={it.desc}
                        leading={it.icon === "orb" ? <Spinner /> : <Icon n={it.icon} size={16} />}
                        meta={it.kind !== "conversa" ? it.kind : undefined} />
                    </div>
                  );
                })}
              </div>
            </Section>
          ))}
          {!flat.length && (searching
            ? <EmptyState title="Buscando…"><Spinner /></EmptyState>
            : <EmptyState icon="search" title="Nada encontrado">Tente outra palavra ou comece com <kbd>/</kbd> para skills.</EmptyState>)}
        </div>
        <div class="pal-f"><span><kbd>↑↓</kbd> navegar</span><span><kbd>Enter</kbd> abrir</span><span><kbd>Esc</kbd> fechar</span><span class="sp" /><span>comece com <kbd>/</kbd> para skills</span></div>
      </div>
    </div>
  );
}
