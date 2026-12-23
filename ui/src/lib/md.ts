import { Marked, type Tokens } from "marked";

// Markdown → HTML seguro e idêntico no servidor e no navegador (sem DOM, sem DOMPurify):
// HTML cru vira texto (só <br> passa), links e imagens só com http(s), mailto ou caminho relativo.
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const safeUrl = (u: string) => { const t = (u || "").trim(); return /^(https?:|mailto:|\/|#|\.{0,2}\/)/i.test(t) || !/^[a-z][\w+.-]*:/i.test(t) ? t : ""; };

const marked = new Marked({ breaks: true, gfm: true, async: false });
marked.use({
  renderer: {
    html({ text }: Tokens.HTML | Tokens.Tag) { return /^<br\s*\/?>$/i.test(text.trim()) ? "<br>" : esc(text); },
    link({ href, title, tokens }: Tokens.Link) {
      const u = safeUrl(href), inner = this.parser.parseInline(tokens);
      if (!u) return inner;
      return `<a href="${esc(u)}"${title ? ` title="${esc(title)}"` : ""} target="_blank" rel="noopener noreferrer">${inner}</a>`;
    },
    image({ href, title, text }: Tokens.Image) {
      const u = safeUrl(href);
      return u ? `<img src="${esc(u)}" alt="${esc(text || "")}"${title ? ` title="${esc(title)}"` : ""} loading="lazy">` : esc(text || "");
    },
  },
});

// Cache por texto: uma mensagem pronta nunca é re-parseada.
const cache = new Map<string, string>();
export function md(text: string): string {
  const hit = cache.get(text);
  if (hit !== undefined) return hit;
  const html = marked.parse(text || "") as string;
  if (text.length > 40) { cache.set(text, html); if (cache.size > 600) cache.delete(cache.keys().next().value!); }
  return html;
}

// Blocos que a UI desenha: ```escolha (JSON), ```painel (nome), ```arquivo (caminhos, um por linha).
export type Segment = { t: "md"; text: string } | { t: "escolha"; raw: string; spec: any } | { t: "painel"; nome: string } | { t: "arquivo"; path: string };
const ESC_RE = /```(escolha|painel|arquivo)[ \t]*\n([\s\S]*?)```/g;
export function segments(text: string): Segment[] {
  const out: Segment[] = []; let last = 0; let m: RegExpExecArray | null;
  ESC_RE.lastIndex = 0;
  while ((m = ESC_RE.exec(text))) {
    if (m.index > last) out.push({ t: "md", text: text.slice(last, m.index) });
    last = ESC_RE.lastIndex;
    if (m[1] === "painel") out.push({ t: "painel", nome: m[2].trim().split(/\s+/)[0].toLowerCase() });
    else if (m[1] === "arquivo") for (const p of m[2].split("\n").map((l) => l.trim()).filter(Boolean)) out.push({ t: "arquivo", path: p });
    else { try { out.push({ t: "escolha", raw: m[2], spec: JSON.parse(m[2]) }); } catch { out.push({ t: "md", text: m[0] }); } }
  }
  if (last < text.length) out.push({ t: "md", text: text.slice(last) });
  return out;
}
