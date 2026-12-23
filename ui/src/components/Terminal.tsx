import { useEffect, useRef, useState } from "preact/hooks";
import { api, getJSON, tilde } from "../lib/api";
import { terms, viewArg, toast } from "../lib/store";
import { ViewHeader } from "./ViewHeader";
import { Button, IconButton, Chip, EmptyState, Sheet, MenuItem, MenuDivider, Section, Spinner, Toolbar } from "../ui";
import type { TermMeta } from "../lib/types";
import "./Terminal.css";

// Terminais do PC (shell local ou SSH) num pty do servidor, desenhados com xterm.js (carregado só quando a tela abre).
// Um terminal por vez na tela; trocar de aba reconecta e o servidor reenvia o histórico recente (256 KB).

declare global { interface Window { Terminal?: any; FitAddon?: any } }

let xtermReady: Promise<void> | null = null;
function loadXterm() {
  const js = (src: string) => new Promise<void>((ok, no) => { const s = document.createElement("script"); s.src = src; s.onload = () => ok(); s.onerror = no; document.head.appendChild(s); });
  if (!document.querySelector('link[data-xterm]')) {
    const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "/vendor/xterm.min.css"; l.dataset.xterm = "1"; document.head.appendChild(l);
  }
  return (xtermReady ||= js("/vendor/xterm.min.js").then(() => js("/vendor/addon-fit.min.js"))
    .then(() => document.fonts?.load("13px 'JetBrains Mono'").then(() => {}, () => {}))
    .catch((e) => { xtermReady = null; throw e; }));
}

type Host = { alias: string; hostname?: string; user?: string };
let hostsCache: Host[] | null = null;
const touch = matchMedia("(pointer: coarse)").matches;
const narrow = () => matchMedia("(max-width: 860px)").matches;

async function createTerm(opts: { cwd?: string; ssh?: string }) {
  const t = await (await api("/api/term/new", opts)).json() as TermMeta;
  if (!terms.value.some((x) => x.id === t.id)) terms.value = [...terms.value, t]; // o SSE confirma logo depois
  return t;
}

export default function Terminal() {
  const list = terms.value;
  const [active, setActive] = useState<string | null>(() => viewArg.peek() || localStorage.getItem("v3.term"));
  const [menu, setMenu] = useState(false);
  const [hosts, setHosts] = useState<Host[] | null>(hostsCache);
  const [hostErr, setHostErr] = useState(false);
  const [busy, setBusy] = useState(false);

  // "pin" = terminal recém-criado (aqui ou em "Terminal aqui" dos arquivos) que o SSE ainda não listou.
  const [pin, setPin] = useState<string | null>(() => viewArg.peek());
  useEffect(() => { if (viewArg.value) { setActive(viewArg.value); setPin(viewArg.value); } }, [viewArg.value]);
  useEffect(() => { if (pin && list.some((t) => t.id === pin)) setPin(null); }, [list, pin]);
  // Terminal escolhido sumiu (fechado em outro aparelho) ou nenhum escolhido: cai no primeiro da lista.
  const cur = list.find((t) => t.id === active) || null;
  const shownId = cur ? cur.id : active && active === pin ? active : list[0]?.id || null;
  useEffect(() => { if (shownId) localStorage.setItem("v3.term", shownId); }, [shownId]);

  const plusRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (menu && !hostsCache) getJSON<any>("/api/catalog").then((c) => { hostsCache = c.ssh || []; setHosts(hostsCache); }).catch(() => setHostErr(true));
  }, [menu]);

  async function open(opts: { cwd?: string; ssh?: string }) {
    setMenu(false); setBusy(true);
    try { const t = await createTerm(opts); setPin(t.id); setActive(t.id); } catch { toast("Não consegui abrir o terminal"); } finally { setBusy(false); }
  }
  async function kill(id: string) {
    const i = list.findIndex((t) => t.id === id);
    await api("/api/term/close", { id }).catch(() => {});
    terms.value = terms.value.filter((t) => t.id !== id);
    if (id === shownId) setActive(list[i + 1]?.id || list[i - 1]?.id || null);
  }

  const shown = list.find((t) => t.id === shownId);
  const noop = () => {};
  return (
    <section class="conv tx">
      <ViewHeader title="Terminal" sub={shown ? (String(shown.title || "").startsWith("shell") ? tilde(String(shown.cwd || "")) : `${shown.title} · ${tilde(String(shown.cwd || ""))}`) : `${list.length} aberto${list.length === 1 ? "" : "s"}`}>
        <span ref={plusRef}><IconButton icon="plus" label="Novo terminal" aria-haspopup="menu" aria-expanded={menu} disabled={busy} onClick={() => setMenu(true)} /></span>
      </ViewHeader>
      <Sheet open={menu} onClose={() => setMenu(false)} title="Novo terminal" anchor={plusRef}>
        <MenuItem icon="term" onClick={() => open({})} hint="~">Shell local</MenuItem>
        <MenuItem icon="folder" onClick={() => open({ cwd: "~/manager/workspace" })} hint="~/manager/workspace">Shell no workspace</MenuItem>
        <MenuDivider />
        <Section title="SSH">
          {hostErr ? <MenuItem disabled onClick={noop}>Não consegui ler os hosts.</MenuItem>
            : !hosts ? <div class="tx-loading"><Spinner /> lendo ~/.ssh/config…</div>
            : !hosts.length ? <MenuItem disabled onClick={noop}>Nenhum host no ~/.ssh/config.</MenuItem>
            : hosts.map((h) => (
              <MenuItem key={h.alias} icon="ext" onClick={() => open({ ssh: h.alias })} hint={h.hostname ? `${h.user ? h.user + "@" : ""}${h.hostname}` : undefined}>
                <span class="mono">{h.alias}</span>
              </MenuItem>
            ))}
        </Section>
      </Sheet>

      {list.length > 0 && (
        <Toolbar>
          <div class="tx-tabs" role="group" aria-label="Terminais abertos">
            {list.map((t) => (
              <span class="tx-tab" key={t.id}>
                <Chip active={t.id === shownId} onClick={() => setActive(t.id)} color={t.alive === false ? "var(--err)" : "var(--ok)"}
                  title={`${t.title} · ${tilde(String(t.cwd || ""))}${t.alive === false ? " (encerrado)" : ""}`}>{t.title || "terminal"}</Chip>
                <IconButton icon="x" size="sm" label={`Encerrar ${t.title || "terminal"}`} onClick={() => kill(t.id)} />
              </span>
            ))}
          </div>
        </Toolbar>
      )}

      {shownId ? <TermPane key={shownId} id={shownId} alive={shown?.alive !== false} />
        : (
          <div class="tx-empty">
            <EmptyState icon="term" title="Nenhum terminal aberto" action={
              <div class="tx-empty-a">
                <Button variant="solid" tone="primary" icon="plus" busy={busy} onClick={() => open({})}>Novo shell</Button>
                <Button onClick={() => setMenu(true)}>SSH…</Button>
              </div>
            }>Abra um shell nesta máquina ou conecte por SSH.</EmptyState>
          </div>
        )}
    </section>
  );
}

// Teclas que o teclado do celular não tem. Ctrl fica "preso" até a próxima tecla.
const KEYS: [string, string][] = [["Esc", "\x1b"], ["Tab", "\t"], ["Ctrl", ""], ["←", "\x1b[D"], ["↑", "\x1b[A"], ["↓", "\x1b[B"], ["→", "\x1b[C"],
  ["|", "|"], ["~", "~"], ["/", "/"], ["-", "-"], ["^C", "\x03"], ["^D", "\x04"], ["^L", "\x0c"]];

function TermPane({ id, alive }: { id: string; alive: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const xt = useRef<any>(null);
  const send = useRef<(d: string) => void>(() => {});
  const [ctrl, setCtrl] = useState(false);
  const ctrlRef = useRef(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let dead = false, es: EventSource | null = null, ro: ResizeObserver | null = null, raf = 0;
    let pending = "", timer = 0;
    send.current = (d) => { pending += d; clearTimeout(timer); timer = window.setTimeout(() => { const data = pending; pending = ""; api("/api/term/input", { id, data }).catch(() => {}); }, 8); };
    loadXterm().then(() => {
      if (dead || !box.current) return;
      const term = new window.Terminal!({
        fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: narrow() ? 12 : 13.5, cursorBlink: true, scrollback: 5000,
        allowProposedApi: false, macOptionIsMeta: true,
        theme: { background: "#0d1116", foreground: "#dfe5ea", cursor: "#f0b23a", selectionBackground: "#3a4a5a" },
      });
      const fit = new window.FitAddon!.FitAddon();
      term.loadAddon(fit); term.open(box.current); xt.current = term;
      term.onData((d: string) => {
        if (ctrlRef.current && d.length === 1) { const c = d.toUpperCase().charCodeAt(0); if (c >= 64 && c <= 95) d = String.fromCharCode(c - 64); ctrlRef.current = false; setCtrl(false); }
        send.current(d);
      });
      let last = "";
      term.onResize(({ cols, rows }: { cols: number; rows: number }) => {
        const k = `${cols}x${rows}`; if (k === last) return; last = k;
        api("/api/term/resize", { id, cols, rows }).catch(() => {});
      });
      const refit = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { try { if (box.current?.offsetWidth) fit.fit(); } catch {} }); };
      ro = new ResizeObserver(refit); ro.observe(box.current);
      try { fit.fit(); } catch {}
      last = `${term.cols}x${term.rows}`; api("/api/term/resize", { id, cols: term.cols, rows: term.rows }).catch(() => {});
      es = new EventSource(`/api/term/stream?id=${encodeURIComponent(id)}`);
      es.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.d) term.write(Uint8Array.from(atob(m.d), (c) => c.charCodeAt(0)));
        if ("exit" in m) { term.write(`\r\n\x1b[33m[processo encerrado: ${m.exit}]\x1b[0m\r\n`); es?.close(); }
      };
      es.onerror = () => { if (!terms.value.some((t) => t.id === id)) { es?.close(); term.write("\r\n\x1b[31m[terminal não existe mais]\x1b[0m\r\n"); } };
      if (!touch) term.focus();
    }).catch(() => !dead && setErr("Não consegui carregar o xterm.js (/vendor)."));
    return () => { dead = true; clearTimeout(timer); cancelAnimationFrame(raf); es?.close(); ro?.disconnect(); xt.current?.dispose(); xt.current = null; };
  }, [id]);

  const key = (label: string, seq: string) => {
    if (label === "Ctrl") { ctrlRef.current = !ctrlRef.current; setCtrl(ctrlRef.current); }
    else { if (ctrlRef.current) { ctrlRef.current = false; setCtrl(false); } send.current(seq); }
    xt.current?.focus();
  };

  return (
    <div class="tx-pane">
      {err ? <div class="tx-err"><EmptyState icon="term" title="Terminal indisponível">{err}</EmptyState></div> : <div class="tx-term" ref={box} onClick={() => xt.current?.focus()} />}
      {!alive && <div class="tx-dead">processo encerrado</div>}
      <div class="tx-keys" role="toolbar" aria-label="Teclas especiais">
        {KEYS.map(([label, seq]) => (
          <button type="button" key={label} class={`tx-key${label === "Ctrl" && ctrl ? " tx-key-on" : ""}`} aria-pressed={label === "Ctrl" ? ctrl : undefined}
            onPointerDown={(e) => e.preventDefault()} onClick={() => key(label, seq)}>{label}</button>
        ))}
      </div>
    </div>
  );
}
