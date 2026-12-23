import { signal } from "@preact/signals";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { api, getJSON, base } from "../lib/api";
import { viewArg, toast } from "../lib/store";
import { ls } from "../lib/env";
import { ViewHeader } from "./ViewHeader";
import { Icon } from "./Icon";
import { Avatar, Button, Chip, EmptyState, IconButton, ListItem, SearchField, Segmented, Skeleton } from "../ui";
import { WlSeg, askManager, crmLoad, useSplit, wl, wlMap, wlOk } from "./Pessoas";
import "./Whats.css";

// WhatsApp: caixa única, só leitura (pessoal pelo bridge, comercial e suporte pelo CRM).
// Nada é enviado daqui: "Pedir ao manager" abre uma conversa nova com o contexto no campo.
type Fonte = "pessoal" | "comercial" | "suporte";
type Chat = { fonte: Fonte; id: string; nome: string; sub?: string; grupo?: boolean; conta?: string | null; preview?: string; at: number; eu?: boolean; esperando?: boolean; novas?: number };
type WMsg = { id: string; eu: boolean; autor?: string; text: string; tipo: string; nomeArquivo?: string; arquivo?: string | null; transcricao?: string | null; at: number };

const FONTES: [string, string][] = [["todas", "Todas"], ["pessoal", "Pessoal"], ["comercial", "Comercial"], ["suporte", "Suporte"]];
const FONTE_NOME: Record<string, string> = { pessoal: "pessoal", comercial: "Comercial (CRM)", suporte: "Suporte (CRM)" };
const WAIT_MS = 7 * 864e5; // "esperando resposta": última mensagem é deles e chegou nos últimos 7 dias
const PAGE = 150;

// Horários sempre em Brasília, seja qual for o fuso do aparelho.
const TZ = "America/Sao_Paulo";
const fDay = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const fHM = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const fWd = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, weekday: "short" });
const fDM = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "2-digit" });
const fLong = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });
const fLongY = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, day: "numeric", month: "long", year: "numeric" });
const dayKey = (t: number) => fDay.format(t);
// Cursor de paginação do WhatsApp pessoal: o servidor devolve em "antes" o horário da mensagem mais NOVA
// (rows.reverse() muda o array antes de ler rows[último]); derivamos do horário da mais antiga, no formato do banco.
const fSql = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const cursor = (fonte: string, antes: string | null, oldest?: WMsg) => (antes && fonte === "pessoal" && oldest ? fSql.format(oldest.at) + "-03:00" : antes);
const hm = (t: number) => fHM.format(t);
function waWhen(t: number) {
  if (!t) return "";
  const k = dayKey(t);
  if (k === dayKey(Date.now())) return hm(t);
  if (k === dayKey(Date.now() - 864e5)) return "ontem";
  if (Date.now() - t < 6 * 864e5) return fWd.format(t).replace(".", "");
  return fDM.format(t);
}
function dayLabel(t: number) {
  const k = dayKey(t);
  if (k === dayKey(Date.now())) return "Hoje";
  if (k === dayKey(Date.now() - 864e5)) return "Ontem";
  return Date.now() - t < 300 * 864e5 ? fLong.format(t) : fLongY.format(t);
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
// Formatação do WhatsApp (*negrito*, _itálico_, ~riscado~) e links, sobre texto já escapado.
function waFmt(s: string) {
  let h = esc(s);
  h = h.replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]]/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);
  return h.replace(/(^|[\s(])\*(?!\s)([^*\n]+?)\*(?=$|[\s).,!?:;])/gm, "$1<b>$2</b>")
    .replace(/(^|[\s(])_(?!\s)([^_\n]+?)_(?=$|[\s).,!?:;])/gm, "$1<i>$2</i>")
    .replace(/(^|[\s(])~(?!\s)([^~\n]+?)~(?=$|[\s).,!?:;])/gm, "$1<s>$2</s>");
}
const fileUrl = (p: string) => `/api/file?path=${encodeURIComponent(p)}`;
const waiting = (c: Chat) => !!c.esperando && Date.now() - c.at < WAIT_MS;
const wlChat = (c: Chat) => (c.fonte !== "pessoal" ? "trabalho" : wlMap.value.get(c.id) || "");

// --- lista de chats: vem inteira uma vez (servidor guarda 60 s); filtros são locais -----------
const chats = signal<Chat[]>([]);
const erros = signal<Record<string, string>>({});
const chatsAt = signal(0);
let loadingP: Promise<void> | null = null;
function waLoad(force = false) {
  if (loadingP) return loadingP;
  if (!force && Date.now() - chatsAt.value < 60e3) return Promise.resolve();
  loadingP = getJSON<{ chats: Chat[]; erros: Record<string, string> }>("/api/wa/chats?fonte=todas")
    .then((d) => { chats.value = d.chats || []; erros.value = d.erros || {}; chatsAt.value = Date.now(); })
    .catch((e) => { erros.value = { geral: e.message }; chatsAt.value ||= 1; })
    .finally(() => (loadingP = null));
  return loadingP;
}

// Matiz estável pelo nome: só para a cor do autor dentro dos balões (mesma fórmula do Avatar do kit).
const hue = (s: string) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;
const FONTE_OPTS = FONTES.map(([value, label]) => ({ value, label, color: value === "todas" ? undefined : `var(--f-${value})` }));

export default function Whats() {
  const [fonte, setFonte] = useState(() => ls.get("v3.wa.fonte") || "todas");
  const [onlyWait, setOnlyWait] = useState(false);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Chat[] | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [sel, setSel] = useState<{ fonte: Fonte; id: string } | null>(null);
  const [qr, setQr] = useState<{ img: string; at: number } | null>(null);
  const [qrHidden, setQrHidden] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const [rootRef, split] = useSplit();

  // atalhos: viewArg "fonte:id" abre a conversa; "wait" mostra só quem espera resposta
  useEffect(() => {
    const a = viewArg.value; if (!a) return;
    if (a === "wait") { setOnlyWait(true); setFonte("todas"); return; }
    const [f, ...id] = a.split(":");
    if (["pessoal", "comercial", "suporte"].includes(f) && id.length) setSel({ fonte: f as Fonte, id: id.join(":") });
  }, [viewArg.value]);
  useEffect(() => {
    waLoad();
    const t = setInterval(() => document.visibilityState === "visible" && waLoad(true), 120e3);
    return () => clearInterval(t);
  }, []);
  useEffect(() => { if (wl.value !== "tudo") crmLoad(); }, [wl.value]);
  useEffect(() => { ls.set("v3.wa.fonte", fonte); setLimit(PAGE); listRef.current?.scrollTo(0, 0); }, [fonte, onlyWait, wl.value]);
  // busca no conteúdo das mensagens (servidor) a partir de 3 letras; nome/prévia filtra na hora
  useEffect(() => {
    setResults(null); setLimit(PAGE);
    const s = q.trim(); if (s.length < 3) return;
    let vivo = true;
    const t = setTimeout(() => getJSON<{ chats: Chat[] }>(`/api/wa/chats?fonte=todas&q=${encodeURIComponent(s)}`).then((d) => vivo && setResults(d.chats || [])).catch(() => {}), 400);
    return () => { vivo = false; clearTimeout(t); };
  }, [q]);
  // WhatsApp desconectado: mostra o QR de pareamento até conectar
  useEffect(() => {
    let vivo = true;
    const poll = () => document.visibilityState === "visible" && getJSON<{ precisa: boolean; img?: string; at?: number }>("/api/wa/qr")
      .then((r) => vivo && setQr(r.precisa && r.img ? { img: r.img, at: r.at || 0 } : null)).catch(() => {});
    poll(); const t = setInterval(poll, 5000);
    return () => { vivo = false; clearInterval(t); };
  }, []);

  const all = chats.value, w = wl.value, f = q.trim().toLowerCase();
  const list = useMemo(() => (results || all).filter((c) => (fonte === "todas" || c.fonte === fonte) && wlOk(wlChat(c)) && (!onlyWait || waiting(c))
    && (results || !f || [c.nome, c.sub, c.preview].some((x) => String(x || "").toLowerCase().includes(f)))), [all, results, fonte, onlyWait, f, w, wlMap.value]);
  const nWait = useMemo(() => { const m: Record<string, number> = { todas: 0 }; for (const c of all) if (waiting(c)) { m.todas++; m[c.fonte] = (m[c.fonte] || 0) + 1; } return m; }, [all]);
  const chat = sel ? all.find((c) => c.fonte === sel.fonte && c.id === sel.id) || results?.find((c) => c.fonte === sel.fonte && c.id === sel.id) || { ...sel, nome: "…", at: 0 } : null;
  const loading = !chatsAt.value;
  const errList = Object.entries(erros.value);
  const solo = !split && !!chat; // celular com uma conversa aberta: ela ocupa a tela e o cabeçalho é o dela

  return (
    <section class={`conv wapp ${split ? "split" : ""} ${sel ? "detail" : ""}`} aria-label="WhatsApp" ref={rootRef}>
      {!solo && (
        <ViewHeader title="WhatsApp" sub="só leitura · nada é enviado daqui">
          <IconButton icon="refresh" label="Atualizar lista" onClick={() => waLoad(true)} />
        </ViewHeader>
      )}
      {qr && qrHidden !== qr.at && (
        <div class="wa-qr" role="alertdialog" aria-label="WhatsApp desconectado">
          <div>
            <b>WhatsApp do manager desconectado</b>
            <p>No celular: WhatsApp → Aparelhos conectados → Conectar aparelho</p>
            <img src={qr.img} alt="QR de pareamento do WhatsApp" />
            <p class="wa-qr-n">Some sozinho ao conectar.</p>
            <Button size="sm" onClick={() => setQrHidden(qr.at)}>Fechar</Button>
          </div>
        </div>
      )}
      <div class="wa-body">
        <div class="wl">
          <div class="wa-tools">
            <div class="wa-f" role="group" aria-label="Fonte">
              {FONTE_OPTS.map((o) => <Chip key={o.value} active={fonte === o.value} color={o.color} count={o.value === "todas" ? null : nWait[o.value] || null} onClick={() => setFonte(o.value)}
                title={o.value === "todas" ? "Todas as fontes" : `${o.label}: ${nWait[o.value] || 0} esperando resposta`}>{o.label}</Chip>)}
              <span class="wa-f-sep" aria-hidden="true" />
              <Chip active={onlyWait} onClick={() => setOnlyWait(!onlyWait)} icon="bell" count={nWait.todas || null} title="Só quem está esperando resposta (últimos 7 dias)">Esperando</Chip>
            </div>
            <WlSeg />
            <SearchField value={q} onInput={setQ} placeholder="Buscar nome, empresa ou mensagem" />
          </div>
          <div class="wa-list" ref={listRef}>
            {errList.map(([k, v]) => <div class="wa-err" key={k} role="status">{k === "empresa" ? "Comercial/Suporte (CRM)" : k === "pessoal" ? "WhatsApp pessoal" : "WhatsApp"} indisponível agora: {v}</div>)}
            {loading ? <Skeleton rows={8} />
              : list.length ? <>
                {list.slice(0, limit).map((c) => <Item key={c.fonte + c.id} c={c} on={!!sel && sel.id === c.id && sel.fonte === c.fonte} onOpen={() => setSel({ fonte: c.fonte, id: c.id })} />)}
                {list.length > limit && <Button variant="ghost" class="wa-more" onClick={() => setLimit(limit + PAGE)}>Mostrar mais ({list.length - limit})</Button>}
              </> : onlyWait ? <EmptyState icon="check" title="Ninguém esperando resposta">Nos últimos 7 dias.</EmptyState>
              : q ? (q.trim().length >= 3 && !results ? <Skeleton rows={3} /> : <EmptyState icon="search" title="Nada encontrado" />)
              : <EmptyState icon="wa" title="Nenhuma conversa" />}
          </div>
        </div>
        <div class="wc">
          {chat ? <ChatView key={chat.fonte + chat.id} chat={chat} solo={solo} onBack={() => setSel(null)} />
            : <EmptyState icon="wa" title="Escolha uma conversa">Pessoal, Comercial e Suporte ficam juntos aqui, só para leitura; para responder, use “Pedir ao manager”.</EmptyState>}
        </div>
      </div>
    </section>
  );
}

// Avatar do kit + ponto com a cor da fonte (pessoal/comercial/suporte).
function ChatAvatar({ c, size = 44 }: { c: Chat; size?: number }) {
  return <span class={`wa-av f-${c.fonte}`}><Avatar name={c.nome} size={size} icon={c.grupo ? "people" : undefined} /></span>;
}

function Item({ c, on, onOpen }: { c: Chat; on: boolean; onOpen: () => void }) {
  const wait = waiting(c);
  return (
    <ListItem active={on} unread={!!c.novas || wait} onClick={onOpen} leading={<ChatAvatar c={c} />}
      title_attr={`${c.nome}${c.sub ? ` · ${c.sub}` : ""} (${c.fonte})${c.novas ? `, ${c.novas} novas` : ""}${wait ? ", aguarda você" : ""}`}
      title={<><span class="wa-nm">{c.nome}</span>{c.sub && <small class="wa-sb">{c.sub}</small>}</>}
      subtitle={c.preview || ""}
      meta={<span class={wait ? "wa-tm-wait" : ""}>{waWhen(c.at)}</span>}
      trailing={c.novas ? <b class="wa-nv">{c.novas > 99 ? "99+" : c.novas}</b> : wait ? <span class="wa-wait">aguarda você</span> : null} />
  );
}

// --- uma conversa aberta ----------------------------------------------------------------------
function ChatView({ chat, solo, onBack }: { chat: Chat; solo: boolean; onBack: () => void }) {
  const [msgs, setMsgs] = useState<WMsg[]>([]);
  const [antes, setAntes] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "err">("loading");
  const [older, setOlder] = useState(false);
  const [img, setImg] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ h: number; top: number } | null>(null); // posição antes de inserir anteriores
  const toEnd = useRef(true);
  const url = (a?: string | null) => `/api/wa/messages?fonte=${chat.fonte}&id=${encodeURIComponent(chat.id)}${a ? `&antes=${encodeURIComponent(a)}` : ""}`;

  const load = async () => {
    try {
      const r = await api(url());
      if (!r.ok) throw new Error(String(r.status));
      const d: { messages: WMsg[]; antes: string | null } = await r.json();
      toEnd.current = true; setMsgs(d.messages.filter((m, i, a) => a.findIndex((x) => x.id === m.id) === i)); setAntes(cursor(chat.fonte, d.antes, d.messages[0])); setState("ok");
    } catch { setState("err"); }
  };
  // atualização: só acrescenta as novas, sem perder as anteriores já carregadas nem a posição
  const refresh = async () => {
    try {
      const d: { messages: WMsg[] } = await getJSON(url());
      setMsgs((cur) => {
        const last = cur[cur.length - 1]?.at || 0, ids = new Set(cur.map((m) => m.id));
        const novas = d.messages.filter((m) => m.at >= last && !ids.has(m.id));
        if (!novas.length) return cur;
        const b = box.current; toEnd.current = !!b && b.scrollHeight - b.scrollTop - b.clientHeight < 80;
        return [...cur, ...novas];
      });
    } catch {}
  };
  const loadOlder = async () => {
    if (!antes || older) return;
    setOlder(true);
    try {
      const d: { messages: WMsg[]; antes: string | null } = await getJSON(url(antes));
      const b = box.current!; anchor.current = { h: b.scrollHeight, top: b.scrollTop };
      setMsgs((cur) => { const ids = new Set(cur.map((m) => m.id)); return [...d.messages.filter((m) => !ids.has(m.id)), ...cur]; }); setAntes(cursor(chat.fonte, d.antes, d.messages[0]));
    } catch { toast("Não deu para carregar as anteriores"); }
    finally { setOlder(false); }
  };

  useEffect(() => { load(); const t = setInterval(() => document.visibilityState === "visible" && refresh(), 60e3); return () => clearInterval(t); }, []);
  useLayoutEffect(() => {
    const b = box.current; if (!b) return;
    if (anchor.current) { b.scrollTop = b.scrollHeight - anchor.current.h + anchor.current.top; anchor.current = null; }
    else if (toEnd.current) { b.scrollTop = b.scrollHeight; toEnd.current = false; }
  }, [msgs]);
  // carrega as anteriores ao chegar perto do topo
  const onScroll = () => { const b = box.current; if (b && b.scrollTop < 120 && antes && !older) loadOlder(); };
  useEffect(() => { // se a primeira página não enche a tela, já busca a anterior
    const b = box.current; if (state === "ok" && b && antes && b.scrollHeight <= b.clientHeight + 40) loadOlder();
  }, [state, msgs.length]);
  useEffect(() => {
    if (!img) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && setImg(null);
    addEventListener("keydown", k); return () => removeEventListener("keydown", k);
  }, [img]);

  const ask = () => {
    if (!msgs.length) return toast("Espere a conversa carregar");
    const fmt = (t: number) => `${fDM.format(t).slice(0, 5)} ${hm(t)}`;
    const quem = (m: WMsg) => m.eu ? (chat.fonte === "pessoal" ? "Eu" : !m.autor || m.autor === "Você" ? "RT" : /^RT\b/.test(m.autor) ? m.autor : `RT (${m.autor})`) : chat.grupo ? m.autor || "alguém" : chat.nome;
    const texto = (m: WMsg) => m.tipo === "audio" ? `[áudio] ${m.transcricao || "(sem transcrição)"}` : m.tipo === "image" ? `[foto] ${m.text || ""}`.trim()
      : m.tipo === "document" ? `[documento] ${m.nomeArquivo || m.text || ""}`.trim() : m.text;
    const ult = msgs.slice(-30);
    askManager(`Leia a conversa do WhatsApp ${FONTE_NOME[chat.fonte]} com ${chat.nome}${chat.sub ? ` (${chat.sub})` : ""} [fonte=${chat.fonte} id=${chat.id}] e prepare uma resposta para eu revisar. Não envie nada.\n\nÚltimas ${ult.length} mensagens, horário de Brasília:\n\n`
      + ult.map((m) => `[${fmt(m.at)}] ${quem(m)}: ${String(texto(m) || "").replace(/\s+/g, " ").trim()}`).join("\n"));
  };

  // um bloco por dia: o rótulo do dia fica grudado no topo só enquanto o dia dele está na tela
  const days: { k: string; at: number; ms: WMsg[] }[] = [];
  for (const m of msgs) { const k = dayKey(m.at); if (days[days.length - 1]?.k !== k) days.push({ k, at: m.at, ms: [] }); days[days.length - 1].ms.push(m); }
  const rows = days.map((d) => (
    <section class="wgrp" key={d.k} aria-label={dayLabel(d.at)}>
      <div class="wday" aria-hidden="true">{dayLabel(d.at)}</div>
      {d.ms.map((m, i) => <Bubble key={m.id} m={m} prev={i ? d.ms[i - 1] : null} chat={chat} onImg={setImg} />)}
    </section>
  ));

  return (
    <>
      <ViewHeader title={chat.nome} close={false} back={solo ? onBack : undefined}
        sub={<><span class={`wa-fonte f-${chat.fonte}`}>{chat.fonte}</span>{chat.sub ? ` · ${chat.sub}` : ""}</>}>
        <IconButton icon="refresh" label="Atualizar conversa" onClick={refresh} />
        <Button variant="solid" tone="primary" icon="chat" onClick={ask} title="Abre uma conversa nova do manager com o contexto no campo, sem enviar nada">
          {solo ? "Pedir" : "Pedir ao manager"}
        </Button>
      </ViewHeader>
      <div class="wmsgs" ref={box} onScroll={onScroll} role="log" aria-label={`Mensagens com ${chat.nome}`} aria-busy={state === "loading" || older}>
        {state === "loading" ? <Skeleton rows={4} />
          : state === "err" ? <EmptyState icon="wa" title="Não consegui abrir esta conversa" action={<Button icon="refresh" onClick={() => { setState("loading"); load(); }}>Tentar de novo</Button>} />
          : <>
            {antes ? <Button size="sm" class="wa-older" busy={older} onClick={loadOlder}>{older ? "Carregando…" : "Carregar anteriores"}</Button>
              : msgs.length ? <div class="wstart">Início da conversa</div> : null}
            {rows.length ? rows : <EmptyState icon="chat" title="Sem mensagens" />}
          </>}
      </div>
      <div class="wfoot">Só leitura: nada é enviado daqui. Horários de Brasília.</div>
      {img && (
        <div class="wlight" role="dialog" aria-label="Foto" onClick={() => setImg(null)}>
          <img src={fileUrl(img)} alt="Foto da conversa" />
          <div class="wlight-a" onClick={(e) => e.stopPropagation()}>
            <Button size="sm" icon="ext" href={fileUrl(img)} target="_blank">Abrir original</Button>
            <Button size="sm" icon="x" onClick={() => setImg(null)} autoFocus>Fechar</Button>
          </div>
        </div>
      )}
    </>
  );
}

// Balões são conteúdo (não controles): estilo próprio. A mídia e as ações dentro deles usam o kit.
function Bubble({ m, prev, chat, onImg }: { m: WMsg; prev: WMsg | null; chat: Chat; onImg: (p: string) => void }) {
  const cont = !!prev && prev.eu === m.eu && prev.autor === m.autor && m.at - prev.at < 5 * 60e3;
  const showAuthor = !cont && (m.eu ? chat.fonte !== "pessoal" && !!m.autor : !!chat.grupo && !!m.autor);
  const t = m.tipo;
  let body: preact.ComponentChildren = null;
  if (t === "image" || t === "sticker") body = m.arquivo
    ? <button type="button" class="wimg" onClick={() => onImg(m.arquivo!)} aria-label="Ampliar foto"><img src={fileUrl(m.arquivo)} loading="lazy" decoding="async" alt={t === "sticker" ? "Figurinha" : "Foto"} class={t === "sticker" ? "stk" : ""} /></button>
    : <div class="media">📷 {t === "sticker" ? "Figurinha" : "Foto"}</div>;
  else if (t === "video") body = m.arquivo ? <video src={fileUrl(m.arquivo)} controls preload="none" /> : <div class="media">🎬 Vídeo</div>;
  else if (t === "audio") body = <>
    {m.arquivo ? <audio src={fileUrl(m.arquivo)} controls preload="none" /> : <div class="media">🎤 Mensagem de voz</div>}
    {m.transcricao ? <div class="trans"><small>Transcrição</small>{m.transcricao}</div> : chat.fonte === "pessoal" ? <div class="media sm">sem transcrição ainda</div> : null}
  </>;
  else if (t === "document" && m.arquivo) body = <Button size="sm" icon="doc" class="wa-doc" href={fileUrl(m.arquivo)} target="_blank">{m.nomeArquivo || base(m.arquivo)}</Button>;
  const txt = t === "audio" && !m.arquivo && /^🎤/.test(m.text) ? "" : t !== "text" && /^(📷 Foto|🎬 Vídeo|📄 )/.test(m.text) && (t !== "document" || m.arquivo) ? "" : m.text;
  if (t === "document" && !m.arquivo && txt) body = <div class="media"><Icon n="doc" /><span dangerouslySetInnerHTML={{ __html: waFmt(txt.replace(/^📄\s*/, "")) }} /></div>;
  const showTxt = txt && !(t === "document" && !m.arquivo);
  return (
    <div class={`bub ${m.eu ? "eu" : ""} ${cont ? "cont" : ""} f-${chat.fonte}`} style={showAuthor ? { "--h": hue(m.autor || "") } : undefined}>
      {showAuthor && <span class="au">{m.autor}</span>}
      {body}
      {showTxt && <span class="tx" dangerouslySetInnerHTML={{ __html: waFmt(txt) }} />}
      <span class="hr">{hm(m.at)}</span>
    </div>
  );
}
