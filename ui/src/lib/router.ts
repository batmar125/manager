// URLs previsíveis: cada tela tem um endereço, que o servidor renderiza (SSR) e o navegador mantém em sincronia.
//   /nova  /c/<id>  /central  /arquivos?a=<caminho>  /terminal  /whatsapp?a=<chat>  /agenda  /pessoas
export type View = "chat" | "central" | "files" | "term" | "wa" | "agenda" | "pessoas";
export type Route = { view: View; id: string | null; arg: string | null };

const SLUG: Record<Exclude<View, "chat">, string> = { central: "central", files: "arquivos", term: "terminal", wa: "whatsapp", agenda: "agenda", pessoas: "pessoas" };
const BY_SLUG = Object.fromEntries(Object.entries(SLUG).map(([v, s]) => [s, v as View]));

export function pathOf(r: Route): string {
  if (r.view === "chat") return r.id ? `/c/${encodeURIComponent(r.id)}` : "/nova";
  return `/${SLUG[r.view]}${r.arg ? `?a=${encodeURIComponent(r.arg)}` : ""}`;
}

export function parse(pathname: string, search = ""): Route {
  const p = pathname.replace(/^\/v3(?=\/|$)/, "").replace(/\/+$/, "") || "/";
  const arg = new URLSearchParams(search).get("a");
  const m = p.match(/^\/c\/([\w-]+)$/);
  if (m) return { view: "chat", id: m[1], arg: null };
  const v = BY_SLUG[p.slice(1)];
  if (v) return { view: v, id: null, arg };
  return { view: "chat", id: null, arg: null }; // "/" e "/nova"
}
