// O mesmo código roda no servidor (SSR) e no navegador. Tudo que toca o navegador passa por aqui.
export const isBrowser = typeof window !== "undefined" && typeof document !== "undefined";

// localStorage que vira no-op no servidor (e não quebra em modo privado).
export const ls = {
  get: (k: string): string | null => { try { return isBrowser ? localStorage.getItem(k) : null; } catch { return null; } },
  set: (k: string, v: string) => { try { if (isBrowser) localStorage.setItem(k, v); } catch {} },
  del: (k: string) => { try { if (isBrowser) localStorage.removeItem(k); } catch {} },
};
export const media = (q: string) => isBrowser && typeof matchMedia === "function" && matchMedia(q).matches;
