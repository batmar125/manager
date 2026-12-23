import { signal } from "@preact/signals";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { getJSON, ago } from "../lib/api";
import { go, openConv, toast } from "../lib/store";
import { ls, media } from "../lib/env";
import { ViewHeader } from "./ViewHeader";
import { Avatar, Button, Card, Chip, EmptyState, ListItem, SearchField, Segmented, Skeleton, Toolbar } from "../ui";
import "./Pessoas.css";

// --- CRM e workloads (compartilhado com WhatsApp e Agenda) -----------------------------------
// Workloads: trabalho / universidade / pessoal. Um filtro global vale para WhatsApp, agenda e pessoas.
export type Workload = "tudo" | "trabalho" | "universidade" | "pessoal";
export type Pessoa = {
  id: string; origem: "wa" | "crm" | string; nome: string; nome_contato?: string; nome_salvo?: string; nome_whats?: string;
  workload: Workload; cargo?: string; organizacao?: string; relacao?: string; quem_e?: string; estilo?: string; como_abordar?: string;
  assuntos?: string[]; pendencias?: string[]; grupos?: string[]; confianca?: string; fone?: string; jid?: string; msgs?: number;
  ultima?: string; linha?: string;
};
export type Grupo = { jid: string; nome: string; msgs?: number; ultima?: string; workload?: Workload | ""; tema?: string };
export type Crm = { gerado?: string; pessoas: Pessoa[]; grupos: Grupo[] };

const WL_OPTS: { value: Workload; label: string }[] = [
  { value: "tudo", label: "Tudo" }, { value: "trabalho", label: "Trabalho" }, { value: "universidade", label: "Universidade" }, { value: "pessoal", label: "Pessoal" },
];
export const WL_EMO: Record<string, string> = { trabalho: "💼", universidade: "🎓", pessoal: "🏠" };
export const wl = signal<Workload>((ls.get("v3.wl") as Workload) || "tudo");
export const wlOk = (w?: string) => wl.value === "tudo" || w === wl.value;
export const crm = signal<Crm | null>(null);
export const wlMap = signal<Map<string, string>>(new Map()); // jid (pessoa ou grupo do WhatsApp pessoal) -> workload
let crmAt = 0, crmP: Promise<Crm> | null = null;

export function crmLoad(force = false): Promise<Crm> {
  if (crm.value && !force && Date.now() - crmAt < 300e3) return Promise.resolve(crm.value);
  if (crmP) return crmP;
  crmP = getJSON<Crm>("/api/pessoas")
    .then((d) => {
      const m = new Map<string, string>();
      for (const g of d.grupos || []) if (g.workload) m.set(g.jid, g.workload);
      for (const p of d.pessoas || []) if (p.jid) m.set(p.jid, p.workload);
      crmAt = Date.now(); wlMap.value = m; crm.value = { gerado: d.gerado, pessoas: d.pessoas || [], grupos: d.grupos || [] };
      return crm.value;
    })
    .catch(() => (crm.value ||= { pessoas: [], grupos: [] }))
    .finally(() => (crmP = null));
  return crmP;
}

// Filtro de workload (o mesmo nas três telas), salvo em v3.wl.
export function WlSeg({ label = "Workload" }: { label?: string }) {
  return <Segmented value={wl.value} options={WL_OPTS} label={label} onChange={(k) => { wl.value = k; ls.set("v3.wl", k); }} />;
}

// Rascunho para uma conversa nova do manager: o compositor lê v3.draft.new ao montar. Nada é enviado sozinho.
export function askManager(text: string) {
  ls.set("v3.draft.new", text);
  openConv(null);
}

// Lista + detalhe lado a lado só quando a tela tem largura (mede o próprio elemento, não a janela).
// No estreito, o detalhe ocupa a tela e o cabeçalho ganha "voltar".
export function useSplit(min = 720) {
  const ref = useRef<HTMLElement>(null);
  const [split, setSplit] = useState(() => !media("(max-width: 860px)"));
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const ok = () => setSplit(el.clientWidth >= min && !media("(max-width: 860px)"));
    ok();
    const ro = new ResizeObserver(ok); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, split] as const;
}

// --- tela ------------------------------------------------------------------------------------
const PAGE = 80;
const norm = (s: unknown) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const ultimaMs = (s?: string) => (s ? Date.parse(s.replace(" ", "T")) : NaN);
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

export default function Pessoas() {
  const [q, setQ] = useState("");
  const [qq, setQq] = useState(""); // busca com atraso
  const [tab, setTab] = useState<"pessoas" | "grupos">("pessoas");
  const [soPend, setSoPend] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [sel, setSel] = useState<string | null>(null);
  const [loading, setLoading] = useState(!crm.value);
  const listRef = useRef<HTMLDivElement>(null);
  const [rootRef, split] = useSplit();

  useEffect(() => { crmLoad(true).finally(() => setLoading(false)); }, []);
  useEffect(() => { const t = setTimeout(() => { setQq(norm(q.trim())); setLimit(PAGE); }, 150); return () => clearTimeout(t); }, [q]);
  useEffect(() => { setLimit(PAGE); listRef.current?.scrollTo(0, 0); }, [wl.value, soPend, tab]);

  const d = crm.value || { pessoas: [], grupos: [] };
  const w = wl.value;
  const pessoas = useMemo(() => {
    // o mesmo telefone no WhatsApp pessoal e no CRM aparece uma vez (fica o perfil com mais mensagens)
    const visto = new Map<string, Pessoa>();
    for (const p of d.pessoas) {
      if (!wlOk(p.workload) || (soPend && !p.pendencias?.length)) continue;
      if (qq && ![p.nome, p.nome_salvo, p.nome_whats, p.organizacao, p.relacao, p.cargo, p.fone, ...(p.assuntos || []), ...(p.grupos || [])].some((x) => norm(x).includes(qq))) continue;
      const k = p.fone || p.id, o = visto.get(k);
      if (!o || (p.msgs || 0) > (o.msgs || 0)) visto.set(k, p);
    }
    return [...visto.values()].sort((a, b) => String(b.ultima || "").localeCompare(String(a.ultima || "")) || (b.msgs || 0) - (a.msgs || 0));
  }, [d, w, soPend, qq]);
  const grupos = useMemo(() => d.grupos.filter((g) => wlOk(g.workload || "pessoal") && (!qq || [g.nome, g.tema].some((x) => norm(x).includes(qq))))
    .sort((a, b) => String(b.ultima || "").localeCompare(String(a.ultima || ""))), [d, w, qq]);
  const porId = useMemo(() => new Map(d.pessoas.map((p) => [p.id, p])), [d]);
  const atual = sel ? porId.get(sel) || null : null;
  const n = tab === "pessoas" ? pessoas.length : grupos.length;
  const solo = !split && !!atual; // celular com uma pessoa aberta
  const more = (total: number) => total > limit && <Button variant="ghost" class="pes-more" onClick={() => setLimit(limit + PAGE)}>Mostrar mais ({total - limit})</Button>;

  return (
    <section class="conv pes" aria-label="Pessoas" ref={rootRef}>
      {solo
        ? <ViewHeader title={atual!.nome} sub={[atual!.cargo, atual!.organizacao].filter(Boolean).join(" · ")} back={() => setSel(null)} />
        : <ViewHeader title="Pessoas" sub={d.gerado ? `CRM de ${new Date(d.gerado).toLocaleDateString("pt-BR")}` : undefined}>
            <Button variant="ghost" size="sm" icon="down" href="/api/pessoas.vcf" download>Contatos .vcf</Button>
          </ViewHeader>}
      <div class={`pes-body ${split ? "split" : ""} ${atual ? "detail" : ""}`}>
        <div class="pes-l">
          <div class="pes-tools">
            <WlSeg />
            <div class="pes-q">
              <SearchField value={q} onInput={setQ} placeholder="Nome, empresa, assunto" />
              <Segmented value={tab} onChange={setTab} label="Lista" options={[{ value: "pessoas", label: "Pessoas" }, { value: "grupos", label: "Grupos" }]} />
            </div>
          </div>
          <Toolbar>
            <span class="pes-n">{loading ? "carregando…" : tab === "pessoas" ? plural(n, "pessoa", "pessoas") : plural(n, "grupo", "grupos")}</span>
            {tab === "pessoas" && <Chip active={soPend} onClick={() => setSoPend(!soPend)}>Só com pendência</Chip>}
          </Toolbar>
          <div class="pes-list" ref={listRef}>
            {loading && !d.pessoas.length ? <Skeleton rows={6} />
              : tab === "pessoas" ? (
                pessoas.length ? <>
                  {pessoas.slice(0, limit).map((p) => (
                    <ListItem key={p.id} active={sel === p.id} unread={!!p.pendencias?.length} onClick={() => setSel(p.id)}
                      leading={<Avatar name={p.nome} size={40} />} title={p.nome}
                      subtitle={[p.relacao, p.organizacao].filter(Boolean).join(" · ") || p.cargo || (p.fone ? "+" + p.fone : "")}
                      meta={p.ultima ? ago(ultimaMs(p.ultima)) : p.origem === "crm" ? "CRM" : ""}
                      trailing={<span title={p.workload} aria-label={p.workload}>{WL_EMO[p.workload]}</span>} />
                  ))}
                  {more(pessoas.length)}
                </> : d.gerado ? <EmptyState icon="people" title="Ninguém com esse filtro" />
                  : <EmptyState icon="people" title="O CRM ainda não foi gerado">Rode workspace/pessoas/build.py.</EmptyState>
              ) : grupos.length ? <>
                {grupos.slice(0, limit).map((g) => (
                  <ListItem key={g.jid} onClick={() => go("wa", "pessoal:" + g.jid)} title_attr="Abrir no WhatsApp"
                    leading={<Avatar name={g.nome} size={40} icon="people" />} title={g.nome} subtitle={g.tema || `${g.msgs || 0} mensagens`}
                    meta={g.ultima ? ago(ultimaMs(g.ultima)) : ""} trailing={<span title={g.workload || ""}>{WL_EMO[g.workload || ""]}</span>} />
                ))}
                {more(grupos.length)}
              </> : <EmptyState icon="people" title="Nenhum grupo com esse filtro" />}
          </div>
        </div>
        <div class="pes-d">
          {atual ? <Detalhe p={atual} solo={solo} />
            : <EmptyState icon="people" title="Escolha uma pessoa">Para ver quem é, como abordar e o que está pendente.</EmptyState>}
        </div>
      </div>
    </section>
  );
}

function Detalhe({ p, solo }: { p: Pessoa; solo: boolean }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { ref.current?.scrollTo(0, 0); ref.current?.focus({ preventScroll: true }); }, [p.id]);
  const copy = (s: string, what: string) => { navigator.clipboard?.writeText(s).then(() => toast(`${what} copiado`), () => toast("Não deu para copiar")); };
  const perguntar = () => askManager(`Sobre ${p.nome} (${[p.relacao, p.organizacao, p.fone ? "+" + p.fone : ""].filter(Boolean).join(", ")}): `);
  const lista = (x?: string[]) => (x?.length ? <ul>{x.map((i, k) => <li key={k}>{i}</li>)}</ul> : null);
  const bloco = (titulo: string, corpo: preact.ComponentChildren, tone?: "live") => <Card tone={tone}><h3>{titulo}</h3>{corpo}</Card>;
  return (
    <article class="pes-det" ref={ref} tabIndex={-1} aria-label={p.nome}>
      {!solo && <header class="pd-h">
        <Avatar name={p.nome} size={56} />
        <div class="pd-t">
          <h2>{p.nome}</h2>
          <span>{[p.cargo, p.organizacao].filter(Boolean).join(" · ")}</span>
        </div>
      </header>}
      <div class="pd-tags">
        <Chip>{WL_EMO[p.workload]} {p.workload.charAt(0).toUpperCase() + p.workload.slice(1)}</Chip>
        {p.relacao && <Chip>{p.relacao}</Chip>}
        {p.ultima && <Chip>última conversa {ago(ultimaMs(p.ultima))} atrás</Chip>}
      </div>
      <div class="pd-acts">
        <Button variant="solid" tone="primary" icon="chat" onClick={perguntar}>Perguntar ao manager</Button>
        {p.jid && <Button icon="wa" onClick={() => go("wa", "pessoal:" + p.jid)}>Abrir conversa</Button>}
        {p.fone && <Button icon="copy" onClick={() => copy("+" + p.fone, "Telefone")}>Telefone</Button>}
        {p.nome_contato && <Button icon="copy" onClick={() => copy(p.nome_contato!, "Nome sugerido")}>Nome sugerido</Button>}
      </div>
      {p.quem_e && bloco("Quem é", <p>{p.quem_e}</p>)}
      {p.pendencias?.length ? bloco("Pendências", lista(p.pendencias), "live") : null}
      {p.como_abordar && bloco("Como abordar", <p>{p.como_abordar}</p>)}
      {p.estilo && bloco("Estilo", <p>{p.estilo}</p>)}
      {p.assuntos?.length ? bloco("Assuntos", lista(p.assuntos)) : null}
      {p.grupos?.length ? bloco("Grupos em comum", <p class="muted">{p.grupos.join(" · ")}</p>) : null}
      {bloco("Contato",
        <dl class="pd-dl">
          <dt>Telefone</dt><dd class="mono">{p.fone ? "+" + p.fone : "sem telefone"}</dd>
          <dt>Salvo como</dt><dd>{p.nome_salvo || "(não salvo)"}</dd>
          {p.nome_contato && <><dt>Sugestão</dt><dd>{p.nome_contato}</dd></>}
        </dl>)}
      <p class="pd-src muted">{p.origem === "crm" ? `Fonte: conversa do CRM da RT${p.linha ? " (" + p.linha + ")" : ""}` : `Fonte: WhatsApp pessoal, ${p.msgs || 0} mensagens no último ano`} · confiança {p.confianca || "?"}</p>
    </article>
  );
}
