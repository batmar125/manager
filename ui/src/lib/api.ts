// Chamadas ao server.mjs. 401 = sessão expirou: recarrega e cai no login.
export async function api(path: string, body?: unknown, method?: string): Promise<Response> {
  const init: RequestInit = body === undefined && !method ? {} : { method: method || "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) };
  const r = await fetch(path, init);
  if (r.status === 401) { location.reload(); throw new Error("401"); }
  return r;
}
export const getJSON = async <T = any>(p: string): Promise<T> => (await api(p)).json();
export const post = async <T = any>(p: string, body: unknown): Promise<T> => (await api(p, body)).json();

export const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? "agora" : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
};
export const dur = (t: number) => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 3600 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : `${Math.floor(s / 3600)} h ${Math.floor(s / 60) % 60} min`;
};
export const base = (p: string) => p.split("/").filter(Boolean).pop() || "/";
// Pasta pessoal do usuário: "~" até o catálogo do servidor informar o caminho real (setHome).
export let HOME = "~";
export const setHome = (h?: string | null) => { if (h) HOME = h.replace(/\/+$/, "") || "/"; };
export const tilde = (p: string) => (p || "").startsWith(HOME) ? "~" + p.slice(HOME.length) : p;
export const size = (n: number) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(1)} GB`;
