import { useEffect, useState } from "preact/hooks";
import { api } from "../lib/api";
import { ls } from "../lib/env";
import { ViewHeader } from "./ViewHeader";
import { Button, Card, EmptyState, IconButton, Section, Segmented, Skeleton, Spinner, Toolbar } from "../ui";
import { WlSeg, WL_EMO, wl, wlOk } from "./Pessoas";
import "./Agenda.css";

// Agenda: lê /api/agenda (iCal secreto do Google, só leitura), agrupa por dia e mostra o botão do Meet.
type Ev = { id: string; titulo: string; local: string; inicio: number; fim: number; diaInteiro: boolean; meet: string; convidados: string[]; recorrente: boolean; tipo: string };
type Dados = { proximos: Ev[]; recentes: Ev[]; atualizado?: number; error?: string };

const TZ = "America/Sao_Paulo";
const fKey = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const fDia = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });
const fHM = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const fDM = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit" });
const DIAS = ["7", "14", "30"] as const;
type Dias = (typeof DIAS)[number];
const DIAS_OPTS = DIAS.map((n) => ({ value: n, label: `${n} dias` }));

export default function Agenda() {
  const [dias, setDias] = useState<Dias>(() => { const v = ls.get("v3.agenda.dias") as Dias; return DIAS.includes(v) ? v : "14"; });
  const [dados, setDados] = useState<Dados | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);

  const load = async () => {
    setBusy(true);
    try {
      const r = await api(`/api/agenda?dias=${dias}`);
      const d: Dados = await r.json();
      if (!r.ok || d.error) throw new Error(d.error || String(r.status));
      setDados(d); setErro(null);
    } catch (e: any) { setErro(e.message); }
    finally { setBusy(false); }
  };
  useEffect(() => { ls.set("v3.agenda.dias", dias); load(); }, [dias]);
  useEffect(() => {
    const a = setInterval(() => document.visibilityState === "visible" && load(), 120e3);
    const b = setInterval(() => tick((x) => x + 1), 60e3); // "agora"/"passou" mudam com o relógio
    return () => { clearInterval(a); clearInterval(b); };
  }, [dias]);

  const agora = Date.now(), hoje = fKey.format(agora), amanha = fKey.format(agora + 864e5);
  const w = wl.value;
  const grupos = new Map<string, Ev[]>();
  for (const e of (dados?.proximos || []).filter((e) => wlOk(e.tipo))) {
    const k = fKey.format(e.inicio); (grupos.get(k) || grupos.set(k, []).get(k)!).push(e);
  }
  const recentes = (dados?.recentes || []).filter((e) => wlOk(e.tipo));
  const nHoje = (grupos.get(hoje) || []).filter((e) => e.fim > agora).length;

  return (
    <section class="conv ag" aria-label="Agenda">
      <ViewHeader title="Agenda" sub={dados ? (nHoje ? `${nHoje} ${nHoje === 1 ? "compromisso" : "compromissos"} hoje` : "nada mais hoje") : undefined}>
        {busy && <Spinner />}
        <IconButton icon="refresh" label="Atualizar" onClick={load} disabled={busy} />
      </ViewHeader>
      <Toolbar>
        <div class="ag-tools">
          <WlSeg />
          <Segmented value={dias} options={DIAS_OPTS} onChange={setDias} label="Período" />
        </div>
      </Toolbar>
      <div class="scroller">
        <div class="ag-wrap">
          {erro && !dados ? <EmptyState icon="cal" title="Não consegui ler a agenda" action={<Button icon="refresh" onClick={load} busy={busy}>Tentar de novo</Button>}>{erro}</EmptyState>
            : !dados ? <Skeleton rows={4} />
            : <>
              {!grupos.size && <EmptyState icon="cal" title="Nada marcado">Nada nos próximos {dias} dias{w !== "tudo" ? ` em ${w}` : ""}.</EmptyState>}
              {[...grupos].map(([k, evs]) => {
                const rel = k === hoje ? "Hoje" : k === amanha ? "Amanhã" : null;
                const dia = fDia.format(evs[0].inicio);
                return (
                  <Section key={k} title={rel ? `${rel} · ${dia}` : dia} action={<span class="ag-n">{evs.length}</span>}>
                    <div class="ag-list">{evs.map((e) => <Evento key={e.id} e={e} agora={agora} />)}</div>
                  </Section>
                );
              })}
              {recentes.length > 0 && (
                <Section title="Últimos">
                  <div class="ag-list">{recentes.map((e) => <Evento key={e.id} e={e} agora={agora} velho />)}</div>
                </Section>
              )}
              {erro && <p class="muted ag-foot" role="status">Falhou ao atualizar: {erro}</p>}
              <p class="muted ag-foot">Só leitura · horários de Brasília{dados.atualizado ? ` · lido às ${fHM.format(dados.atualizado)}` : ""}</p>
            </>}
        </div>
      </div>
    </section>
  );
}

function Evento({ e, agora, velho }: { e: Ev; agora: number; velho?: boolean }) {
  const passou = velho || e.fim < agora, ja = !passou && e.inicio <= agora + 10 * 60e3;
  const link = /^https?:\/\//.test(e.local) ? e.local : "";
  const local = link ? "" : e.local;
  const rot = /meet\.google/.test(e.meet) ? "Meet" : /zoom/.test(e.meet) ? "Zoom" : /teams/.test(e.meet) ? "Teams" : "reunião";
  return (
    <Card tone={ja ? "live" : undefined} class={`ag-ev ${passou ? "ag-passou" : ""}`}>
      <span class="ag-hr">
        {velho ? fDM.format(e.inicio) : e.diaInteiro ? "dia todo" : <><b>{fHM.format(e.inicio)}</b><span>{fHM.format(e.fim)}</span></>}
      </span>
      <span class="ag-tx">
        <b>{e.titulo}{e.recorrente && <span class="ag-rec" title="Recorrente" aria-label="recorrente"> ↻</span>}</b>
        <span class="ag-sub">
          <span class="ag-tipo">{WL_EMO[e.tipo]} {e.tipo}</span>
          {local && <span>{local}</span>}
          {link && <a href={link} target="_blank" rel="noopener noreferrer">{link.replace(/^https?:\/\/(www\.)?/, "").slice(0, 40)}</a>}
          {e.convidados.length > 0 && <span title={e.convidados.join(", ")}>{e.convidados.length} {e.convidados.length === 1 ? "convidado" : "convidados"}</span>}
        </span>
      </span>
      {ja && <span class="ag-now">agora</span>}
      {e.meet && !velho && e.fim > agora && <Button class="ag-meet" variant="solid" tone="primary" size="sm" icon="ext" href={e.meet} target="_blank">Entrar no {rot}</Button>}
    </Card>
  );
}
