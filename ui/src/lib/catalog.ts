import { signal } from "@preact/signals";
import { api, getJSON, HOME, setHome } from "./api";

// Catálogo do servidor (skills, modelos, subagentes, SSH). A 1ª leitura é lenta: carrega sob demanda,
// guarda em memória e no localStorage (com data) e renova em segundo plano quando estiver velho.
export type Skill = { name: string; description: string };
export type Model = { value: string; name: string; description?: string };
export type Catalog = {
  skills: Skill[]; models: Model[]; agents: Skill[]; ssh: { alias: string; hostname?: string }[];
  home?: string; root?: string; workspace?: string; at: number;
};

const KEY = "v3.catalog";
const STALE = 6 * 3600e3;

function stored(): Catalog | null {
  try { const c = JSON.parse(localStorage.getItem(KEY) || "null"); return c?.skills ? c : null; } catch { return null; }
}
const cut = (s: string, n: number) => (s && s.length > n ? s.slice(0, n - 1) + "…" : s || "");

export const catalog = signal<Catalog | null>(stored());
setHome(catalog.value?.home);
export const catalogLoading = signal(false);
let inflight: Promise<Catalog | null> | null = null;

export function loadCatalog(force = false): Promise<Catalog | null> {
  if (inflight && !force) return inflight;
  catalogLoading.value = true;
  inflight = getJSON<any>("/api/catalog" + (force ? "?refresh=1" : ""))
    .then((d) => {
      // Só o que a UI usa (nada de chaves/serviços no localStorage).
      const c: Catalog = {
        skills: (d.skills || []).map((s: Skill) => ({ name: s.name, description: cut(s.description, 400) })),
        models: (d.models || []).map((m: Model) => ({ value: m.value, name: m.name, description: m.description })),
        agents: (d.agents || []).map((s: Skill) => ({ name: s.name, description: cut(s.description, 200) })),
        ssh: (d.ssh || []).map((h: any) => ({ alias: h.alias, hostname: h.hostname })),
        home: d.home, root: d.root, workspace: d.workspace, at: Date.now(),
      };
      catalog.value = c;
      setHome(c.home);
      try { localStorage.setItem(KEY, JSON.stringify(c)); } catch {}
      return c;
    })
    .catch(() => catalog.value)
    .finally(() => { catalogLoading.value = false; inflight = null; });
  return inflight;
}

/** Devolve o que já tem na hora; busca se não tiver nada e renova se estiver velho. */
export function ensureCatalog(): Promise<Catalog | null> {
  const c = catalog.value;
  if (!c) return loadCatalog();
  if (Date.now() - c.at > STALE) loadCatalog();
  return Promise.resolve(c);
}

export const home = () => catalog.value?.home || HOME;
export const expandHome = (p: string) => (p === "~" || p.startsWith("~/") ? home() + p.slice(1) : p);

export const EFFORTS: [string, string][] = [["", "padrão"], ["low", "baixo"], ["medium", "médio"], ["high", "alto"], ["xhigh", "muito alto"], ["max", "máximo"]];
export const effortName = (v: string | null | undefined) => EFFORTS.find((e) => e[0] === (v || ""))?.[1] || v || "padrão";
export const modelName = (v: string | null | undefined) => (!v ? "padrão" : catalog.value?.models.find((m) => m.value === v)?.name || v);

// Comandos do próprio manager (não são skills do Claude).
export const BUILTINS: Skill[] = [
  { name: "goal", description: "Objetivo: o Claude só para quando a condição for cumprida. /goal clear encerra." },
  { name: "qwen", description: "Liga o Qwen 3.8 27B local nesta conversa (GPU). Pode vir com a pergunta: /qwen <pergunta>." },
  { name: "qwen-off", description: "Desliga o modo Qwen e descarrega o modelo da GPU." },
  { name: "loop", description: "(modo Qwen) /loop 15m <pedido> repete o pedido no intervalo; /loop stop encerra." },
];

// Lista de pasta para o @caminho (cache curto: digitar não repete a chamada).
export type FsEntry = { name: string; dir: boolean; size: number };
const fsCache = new Map<string, { at: number; entries: FsEntry[] | null }>();
export async function fsList(path: string): Promise<FsEntry[] | null> {
  const c = fsCache.get(path);
  if (c && Date.now() - c.at < 15000) return c.entries;
  const r = await api(`/api/fs?path=${encodeURIComponent(path)}&hidden=1`);
  const j = r.ok ? await r.json() : null;
  const entries = j?.entries || null;
  fsCache.set(path, { at: Date.now(), entries });
  return entries;
}

// Texto que outra parte da UI (ex.: paleta → skill) quer pôr no compositor aberto.
export const pendingInsert = signal<string | null>(null);
