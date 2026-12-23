import { useSignal, useComputed } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { convs, activeId, openConv, unreadCount, runningCount, view, usage, online, go, type View } from "../lib/store";
import { pathOf } from "../lib/router";
import { ago, getJSON } from "../lib/api";
import { ls } from "../lib/env";
import { Icon } from "./Icon";
import { Palette, openPalette } from "./Palette";
import { IconButton, SearchField, ListItem, Section, EmptyState, Button } from "../ui";
import type { ConvMeta } from "../lib/types";

// Faixa fixa com os objetivos de /api/metas (só aparece se o servidor tiver metas). Clique abre o painel completo.
function MetasStrip() {
  const d = useSignal<any>(null);
  useEffect(() => {
    const load = () => getJSON<any>("/api/metas").then((r) => (d.value = r)).catch(() => {});
    load();
    const t = setInterval(load, 5 * 60 * 1000);
    return () => clearInterval(t);
  }, []);
  const objs: any[] = d.value?.objetivos || [];
  if (!objs.length) return null;
  return (
    <a class="metas-strip" href="/metas/" target="_blank" title={`Metas · medido ${d.value.gerado_em} · clique para ver todas`}>
      {objs.map((o) => {
        const p = o.progresso == null ? null : Math.round(o.progresso * 100);
        return (
          <div class="ms-row" key={o.id}>
            <span class="ms-n">{o.curto || o.nome}</span>
            <span class="ms-bar"><i style={{ width: `${p ?? 0}%` }} class={p == null ? "" : p >= 90 ? "ok" : p >= 60 ? "at" : "lo"} /></span>
            <span class="ms-v" title={o.tendencia ? `${o.tendencia} nos últimos 7 dias` : "sem histórico ainda"}>
              {p == null ? "—" : `${p}%`}{o.tendencia === "aproximando" ? "↗" : o.tendencia === "afastando" ? "↘" : o.tendencia === "estável" ? "→" : ""}
            </span>
            <span class="ms-w" title="parcela do seu trabalho nos últimos 30 dias">{o.pct}%⚒</span>
          </div>
        );
      })}
    </a>
  );
}

// Telas da barra de atalhos: [tela, ícone, rótulo].
const NAV: [View, string, string][] = [["wa", "wa", "WhatsApp"], ["files", "folder", "Arquivos"], ["term", "term", "Terminal"], ["agenda", "cal", "Agenda"], ["pessoas", "people", "Pessoas"]];

export function Sidebar() {
  const q = useSignal("");
  const hits = useSignal<string[] | null>(null); // ids da busca semântica (/api/search)
  const limit = useSignal(60);

  // Filtro por título é instantâneo; a busca semântica entra depois de 350 ms.
  useEffect(() => {
    const t = q.value.trim();
    if (t.length < 3) { hits.value = null; return; }
    const h = setTimeout(async () => {
      try { const r = await getJSON<any>(`/api/search?q=${encodeURIComponent(t)}`); hits.value = (r.results || []).map((x: any) => x.id).filter(Boolean); } catch { hits.value = null; }
    }, 350);
    return () => clearTimeout(h);
  }, [q.value]);

  const groups = useComputed(() => {
    const t = q.value.trim().toLowerCase(), list = convs.value;
    if (t) {
      const byTitle = list.filter((c) => c.title.toLowerCase().includes(t) || c.tail?.toLowerCase().includes(t));
      const extra = (hits.value || []).map((id) => list.find((c) => c.id === id)).filter((c): c is ConvMeta => !!c && !byTitle.includes(c));
      return [{ name: "Resultados", items: [...byTitle, ...extra] }];
    }
    const pinned = list.filter((c) => c.pinned), live = list.filter((c) => !c.pinned && c.running), rest = list.filter((c) => !c.pinned && !c.running);
    return [{ name: "Fixadas", items: pinned }, { name: "Trabalhando", items: live }, { name: "Recentes", items: rest.slice(0, limit.value) }].filter((g) => g.items.length);
  });

  const badge = runningCount.value || unreadCount.value || null;
  return (
    <aside class="side" aria-label="Conversas">
      <div class="side-h">
        <span class={`brand ${online.value ? "" : "off"}`} title={online.value ? "conectado" : "sem conexão"}><i />Manager</span>
        <span class="sp" />
        <IconButton icon="bell" label="Central: o que está rodando e o que espera você" active={view.value === "central"} badge={badge}
          onClick={() => go(view.value === "central" ? "chat" : "central")} />
        <IconButton icon="plus" label="Nova conversa" tone="primary" onClick={() => openConv(null)} />
      </div>
      <div class="side-search">
        <SearchField value={q.value} onInput={(v) => (q.value = v)} placeholder="Filtrar conversas"
          onEnter={() => { const first = groups.value[0]?.items[0]; if (first) openConv(first.id); }}
          trailing={<button type="button" class="kbtn" onClick={openPalette} title="Buscar tudo: conversas, skills, telas, ações (Ctrl K)" aria-label="Abrir busca geral (Ctrl K)">Ctrl K</button>} />
      </div>
      <MetasStrip />
      <nav class="list">
        {groups.value.map((g) => (
          <Section key={g.name} title={g.name}>
            {g.items.map((c) => <ConvItem key={c.id} c={c} active={c.id === activeId.value && view.value === "chat"} />)}
          </Section>
        ))}
        {!q.value && convs.value.length > limit.value && <Button variant="ghost" size="sm" class="more" onClick={() => (limit.value += 60)}>Mostrar mais ({convs.value.length - limit.value})</Button>}
        {!convs.value.length && <EmptyState icon="chat" title={online.value ? "Nenhuma conversa ainda" : "Conectando…"} />}
        {q.value && !groups.value[0]?.items.length && <EmptyState icon="search" title="Nada encontrado">{hits.value === null && q.value.length >= 3 ? "Procurando por assunto…" : "Tente outras palavras ou Ctrl K."}</EmptyState>}
      </nav>
      <nav class="tools" aria-label="Telas">
        {NAV.map(([v, ico, label]) => (
          <a key={v} href={pathOf({ view: v, id: null, arg: null })} class={view.value === v ? "on" : ""} aria-current={view.value === v ? "page" : undefined}
            onClick={(e) => { if (!e.ctrlKey && !e.metaKey && e.button === 0) { e.preventDefault(); go(v); } }}><Icon n={ico} size={17} /><span>{label}</span></a>
        ))}
        <a href="/fila/" target="_blank" rel="noopener"><Icon n="send" size={17} /><span>Fila</span></a>
        <a href="/eu/" target="_blank" rel="noopener"><Icon n="tasks" size={17} /><span>Tarefas</span></a>
      </nav>
      <UsageBar />
      <div class="side-f">
        <Button variant="ghost" size="sm" icon="theme" onClick={toggleTheme}>Tema</Button>
        <Button variant="ghost" size="sm" href="/v2">UI antiga</Button>
      </div>
      <Palette onTheme={toggleTheme} />
    </aside>
  );
}

function ConvItem({ c, active }: { c: ConvMeta; active: boolean }) {
  const dot = c.running ? "run" : c.unread ? "new" : c.status === "error" ? "err" : "";
  return (
    <ListItem href={pathOf({ view: "chat", id: c.id, arg: null })} onClick={() => openConv(c.id)} active={active} unread={c.unread} title_attr={c.title}
      leading={<span class={`dot ${dot}`} />}
      title={<>{c.pinned && <Icon n="pin" size={12} />}{c.title}</>}
      subtitle={c.running ? c.activity || "trabalhando…" : c.tail}
      meta={<>{ago(c.updatedAt)}{c.queued ? <b class="u-count" title="mensagens na fila">{c.queued}</b> : null}</>} />
  );
}

function UsageBar() {
  const u = usage.value;
  if (!u?.five) return null;
  const row = (label: string, x?: { pct: number | null }) => x?.pct == null ? null : (
    <div class="ub"><span>{label}</span><i><b style={{ width: `${Math.min(100, x.pct)}%` }} class={x.pct > 85 ? "hot" : ""} /></i><span>{Math.round(x.pct)}%</span></div>
  );
  return <div class="usage" title="Uso da assinatura Claude">{row("5 h", u.five)}{row("7 d", u.week)}</div>;
}

export function toggleTheme() {
  const r = document.documentElement, cur = r.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const next = cur === "dark" ? "light" : "dark";
  r.dataset.theme = next; ls.set("v2.theme", next);
}
