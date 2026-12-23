import { signal, computed, batch } from "@preact/signals";
import { api, getJSON } from "./api";
import type { ConvMeta, Msg, Note, Part, TermMeta, Usage } from "./types";
import { isBrowser } from "./env";
import { pathOf, parse, type Route, type View } from "./router";
export type { View } from "./router";

// --- estado global --------------------------------------------------------------------------
export const convs = signal<ConvMeta[]>([]);
export const terms = signal<TermMeta[]>([]);
export const notes = signal<Note[]>([]);
export const usage = signal<Usage | null>(null);
export const online = signal(true); // só vira false depois de uma falha real de conexão
export const activeId = signal<string | null>(null);
export const drawer = signal(false); // lista de conversas no celular
export const view = signal<View>("chat");
export const viewArg = signal<string | null>(null); // ex.: caminho para "files", chat para "wa"

// --- navegação: o estado da tela sempre corresponde à URL ------------------------------------
function applyRoute(r: Route) {
  batch(() => { view.value = r.view; viewArg.value = r.arg; activeId.value = r.view === "chat" ? r.id : activeId.value; drawer.value = false; });
}
function navigate(r: Route, replace = false) {
  applyRoute(r);
  if (!isBrowser) return;
  const url = pathOf(r);
  if (url !== location.pathname + location.search) history[replace ? "replaceState" : "pushState"](null, "", url);
}
export function go(v: View, arg: string | null = null) {
  if (v === "chat") return openConv(activeId.value);
  navigate({ view: v, id: null, arg });
}
if (isBrowser) addEventListener("popstate", () => { const r = parse(location.pathname, location.search); applyRoute(r); if (r.id) markSeen(r.id); });
export const toastMsg = signal<string | null>(null);

export const unreadCount = computed(() => convs.value.filter((c) => c.unread).length);
export const runningCount = computed(() => convs.value.filter((c) => c.running).length);

let toastTimer = 0;
export function toast(msg: string) {
  toastMsg.value = msg; clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastMsg.value = null), 2800);
}

export function openConv(id: string | null) {
  const prev = activeId.value;
  if (prev && prev !== id) api("/api/leave", { conv: prev }).catch(() => {}); // gera palavras-chave da conversa que saiu
  navigate({ view: "chat", id, arg: null });
  // O servidor usa este cookie para abrir a última conversa em "/".
  if (isBrowser && id) document.cookie = `v3c=${id}; Path=/; Max-Age=31536000; SameSite=Strict`;
  if (id) markSeen(id);
}
export function markSeen(id: string) {
  const c = convs.value.find((x) => x.id === id);
  if (c?.unread && isBrowser && document.visibilityState === "visible") api("/api/seen", { conv: id }).catch(() => {});
}

// --- uma conversa aberta: mensagens paginadas + turno ao vivo ---------------------------------
const PAGE = 30;
export class ConvState {
  id: string;
  messages = signal<Msg[]>([]);
  offset = signal(0); // índice da primeira mensagem carregada
  loading = signal(false);
  loaded = signal(false);
  queue = signal<string[]>([]);
  error = signal<string | null>(null);
  private pending: Array<(parts: Part[]) => void> = [];
  private raf = 0;

  constructor(id: string) { this.id = id; }

  // Estado que veio pronto do servidor (SSR): não precisa buscar de novo.
  seed(s: { messages: Msg[]; offset: number; queue?: string[] }) {
    batch(() => { this.messages.value = s.messages; this.offset.value = s.offset; this.queue.value = s.queue || []; this.loaded.value = true; });
  }

  async load() {
    this.loading.value = true; this.error.value = null;
    try {
      const s = await getJSON(`/api/conv?id=${encodeURIComponent(this.id)}&lite&limit=${PAGE}`);
      if (s.error) throw new Error(s.error);
      batch(() => { this.messages.value = s.messages; this.offset.value = s.offset; this.queue.value = s.queue || []; this.loaded.value = true; });
    } catch (e: any) { this.error.value = e.message; }
    finally { this.loading.value = false; }
  }

  async loadOlder() {
    if (this.loading.value || this.offset.value <= 0) return false;
    this.loading.value = true;
    try {
      const s = await getJSON(`/api/conv?id=${encodeURIComponent(this.id)}&lite&limit=${PAGE}&before=${this.offset.value}`);
      batch(() => { this.messages.value = [...s.messages, ...this.messages.value]; this.offset.value = s.offset; });
      return true;
    } finally { this.loading.value = false; }
  }

  // Mudanças no turno ao vivo são juntadas por quadro: 50 deltas/s viram no máximo 60 renders/s só da última mensagem.
  private mutateLive(fn: (parts: Part[]) => void) {
    this.pending.push(fn);
    if (!this.raf) this.raf = requestAnimationFrame(() => this.flush());
  }
  private flush() {
    this.raf = 0;
    const msgs = this.messages.value, last = msgs[msgs.length - 1];
    if (!last || last.role !== "assistant") { this.pending = []; return; }
    const parts = last.parts.map((p) => (p.kind === "text" ? { ...p } : p));
    for (const fn of this.pending) fn(parts);
    this.pending = [];
    this.messages.value = [...msgs.slice(0, -1), { ...last, parts }];
  }

  onEvent(ev: any) {
    switch (ev.type) {
      case "user":
        this.messages.value = [...this.messages.value, ev.message];
        if (this.queue.value[0] === ev.message.text) this.queue.value = this.queue.value.slice(1);
        break;
      case "start": this.messages.value = [...this.messages.value, { role: "assistant", parts: [] }]; break;
      case "delta": this.mutateLive((parts) => { const l = parts[parts.length - 1]; if (l?.kind === "text") l.text += ev.text; else parts.push({ kind: "text", text: ev.text }); }); break;
      case "tool": this.mutateLive((parts) => parts.push(ev.part)); break;
      case "tool_update": this.mutateLive((parts) => { const i = parts.findIndex((p: any) => p.id === ev.part.id); if (i >= 0) parts[i] = ev.part; }); break;
      case "end": {
        cancelAnimationFrame(this.raf); this.raf = 0; this.pending = [];
        const msgs = this.messages.value;
        this.messages.value = msgs.length && msgs[msgs.length - 1].role === "assistant" ? [...msgs.slice(0, -1), ev.message] : [...msgs, ev.message];
        break;
      }
      case "queue": this.queue.value = ev.queue; break;
    }
  }
}

const states = new Map<string, ConvState>();
export function convState(id: string): ConvState {
  let s = states.get(id);
  if (!s) { s = new ConvState(id); states.set(id, s); s.load(); }
  // Mantém só as 6 conversas mais recentes na memória.
  if (states.size > 6) for (const k of states.keys()) { if (k !== id && k !== activeId.value) { states.delete(k); if (states.size <= 6) break; } }
  return s;
}

// --- eventos do servidor (SSE leve: cartões de ferramenta sem entrada/saída) -----------------
let es: EventSource | null = null;
export function connect() {
  es?.close();
  es = new EventSource("/api/events?lite");
  let first = true;
  es.onopen = () => (online.value = true);
  es.onerror = () => { online.value = false; first = true; };
  es.onmessage = (e) => {
    const ev = JSON.parse(e.data);
    switch (ev.type) {
      case "usage": usage.value = ev.usage; return;
      case "notes": notes.value = ev.notes; return;
      case "note": notes.value = [...notes.value.slice(-299), ev.note]; sysNotify(ev.note); return;
      case "seen": notes.value = notes.value.map((n) => (!ev.conv || n.conv === ev.conv ? { ...n, read: true } : n)); return;
      case "activity": convs.value = convs.value.map((c) => (c.id === ev.conv ? { ...c, activity: ev.activity, tail: ev.tail } : c)); return;
      case "list":
        batch(() => { convs.value = ev.convs; terms.value = ev.terms || []; });
        if (first) { first = false; for (const s of states.values()) s.load(); } // reconectou: pode ter perdido eventos
        if (activeId.value) markSeen(activeId.value);
        return;
      case "meta": convs.value = convs.value.map((c) => (c.id === ev.conv ? { ...c, ...ev.meta } : c)); return;
    }
    if (ev.conv) states.get(ev.conv)?.onEvent(ev);
  };
}

function sysNotify(n: Note) {
  const txt: Record<string, string> = { ok: "terminou", error: "deu erro", stopped: "foi interrompida", "goal-met": "cumpriu o objetivo" };
  if (document.visibilityState === "visible" && n.conv === activeId.value) return;
  if ("Notification" in window && Notification.permission === "granted" && document.visibilityState !== "visible")
    new Notification(n.title, { body: `${txt[n.kind] || n.kind}${n.text ? ": " + n.text : ""}`.slice(0, 180), tag: n.conv });
}

if (isBrowser) document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && activeId.value) markSeen(activeId.value); });

export const metaOf = (id: string | null) => (id ? convs.value.find((c) => c.id === id) || null : null);

// --- SSR: o servidor injeta o estado inicial; o cliente começa exatamente dele (hidratação sem diferença) ---
export type Initial = { route: Route; convs: ConvMeta[]; terms: TermMeta[]; notes: Note[]; usage: Usage | null;
  conv: ({ conv: string; messages: Msg[]; offset: number; queue?: string[] }) | null };
export function seedState(s: Initial) {
  states.clear();
  batch(() => {
    convs.value = s.convs || []; terms.value = s.terms || []; notes.value = s.notes || []; usage.value = s.usage || null;
    view.value = s.route.view; viewArg.value = s.route.arg; activeId.value = s.route.id; drawer.value = false;
  });
  if (s.conv) { const st = new ConvState(s.conv.conv); st.seed(s.conv); states.set(st.id, st); }
}
