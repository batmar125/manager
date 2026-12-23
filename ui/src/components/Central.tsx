import { useEffect, useState } from "preact/hooks";
import { convs, notes, openConv } from "../lib/store";
import { api, ago, dur } from "../lib/api";
import { ViewHeader } from "./ViewHeader";
import { Button, Card, EmptyState, ListItem, Section } from "../ui";

const NOTE: Record<string, [string, string]> = { ok: ["✓", "terminou"], error: ["✕", "deu erro"], stopped: ["■", "foi interrompida"], "goal-met": ["🎯", "cumpriu o objetivo"], "goal-paused": ["⏸", "pausou o objetivo"], "goal-capped": ["⏸", "atingiu o teto"] };

// Central: o que está rodando, o que espera você e o histórico de notificações.
export function Central() {
  const [, tick] = useState(0);
  const live = convs.value.filter((c) => c.running);
  const waiting = convs.value.filter((c) => !c.running && c.unread);
  useEffect(() => { if (!live.length) return; const h = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(h); }, [live.length]);
  const hist = notes.value.slice(-60).reverse();
  return (
    <section class="central">
      <ViewHeader title="Central" sub={`${live.length} trabalhando · ${waiting.length} esperando você`} />
      <div class="scroller"><div class="cards">
        <Section title="Trabalhando agora">
          {!live.length && <EmptyState icon="check" title="Nada rodando" />}
          {live.map((c) => (
            <Card key={c.id} tone="live" onClick={() => openConv(c.id)}>
              <div class="card-h"><span class="orb" /><b>{c.title}</b><span class="sp" />{c.startedAt && <span class="mono muted">{dur(c.startedAt)}</span>}
                <Button size="sm" tone="danger" icon="stop" onClick={(e: MouseEvent) => { e.stopPropagation(); api("/api/stop", { conv: c.id, src: "v3-central" }); }}>Parar</Button></div>
              <div class="card-a mono">{c.activity || "pensando…"}</div>
              {c.tail && <p class="card-t">{c.tail}</p>}
            </Card>
          ))}
        </Section>
        {waiting.length > 0 && (
          <Section title="Esperando você" action={<Button variant="ghost" size="sm" onClick={() => api("/api/seen", { all: true })}>Marcar todas como lidas</Button>}>
            {waiting.map((c) => (
              <Card key={c.id} onClick={() => openConv(c.id)}>
                <div class="card-h"><span class="dot new" /><b>{c.title}</b><span class="sp" /><span class="muted">{ago(c.updatedAt)}</span></div>
                {c.tail && <p class="card-t">{c.tail}</p>}
              </Card>
            ))}
          </Section>
        )}
        <Section title="Notificações">
          {!hist.length && <EmptyState icon="bell" title="Sem notificações" />}
          {hist.map((n) => (
            <ListItem key={n.id} unread={!n.read} onClick={() => openConv(n.conv)} class={`note ${n.kind}`}
              leading={<span class="n-i">{NOTE[n.kind]?.[0] || "•"}</span>}
              title={<>{n.title} <span class="muted n-k">{NOTE[n.kind]?.[1] || n.kind}</span></>}
              subtitle={n.text} meta={ago(n.at)} />
          ))}
        </Section>
      </div></div>
    </section>
  );
}
