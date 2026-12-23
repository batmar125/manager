import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { RefObject } from "preact";
import { BUILTINS, catalog, ensureCatalog, expandHome, fsList } from "../lib/catalog";
import { size, tilde } from "../lib/api";
import { Icon } from "./Icon";
import { Spinner } from "../ui";
import "./autocomplete.css";

// Autocomplete do compositor: "/" completa skills, "@" completa caminhos (navega pastas a cada "/").
type Item = { label: string; desc: string; value: string; keep?: boolean; dir?: boolean };
type State = { kind: "skill" | "path"; items: Item[]; sel: number; from: number; to: number; loading?: boolean; dir?: string };

const shortDesc = (s: string) => { const f = (s || "").split(/(?<=[.!?])\s/)[0]; return f.length > 140 ? f.slice(0, 139) + "…" : f; };

export function useAutocomplete({ ta, cwd, setText }: { ta: RefObject<HTMLTextAreaElement | null>; cwd: () => string; setText: (v: string) => void }) {
  const [st, setStState] = useState<State | null>(null);
  // Espelho síncrono: setas + Enter rápidos não podem ler a seleção de um render atrasado.
  const cur = useRef<State | null>(null);
  const setSt = (s: State | null) => { cur.current = s; setStState(s); };
  const seq = useRef(0);
  const listId = useRef("ac" + Math.random().toString(36).slice(2, 8)).current;

  const close = () => { seq.current++; setSt(null); };

  const update = async () => {
    const el = ta.current; if (!el) return;
    const at = el.selectionStart ?? el.value.length;
    if (el.selectionEnd !== at) return close();
    const pre = el.value.slice(0, at);
    const my = ++seq.current;
    let m: RegExpMatchArray | null;
    if ((m = pre.match(/(?:^|\s)\/([\w:.-]*)$/))) {
      // Só no começo de uma linha/palavra; "a/b" não abre.
      const q = m[1].toLowerCase(), from = at - m[1].length - 1;
      const build = () => [...BUILTINS, ...(catalog.value?.skills || [])]
        .filter((s, i, all) => s.name.toLowerCase().includes(q) && all.findIndex((x) => x.name === s.name) === i)
        .sort((a, b) => a.name.toLowerCase().indexOf(q) - b.name.toLowerCase().indexOf(q) || a.name.localeCompare(b.name))
        .slice(0, 40).map((s) => ({ label: "/" + s.name, desc: shortDesc(s.description), value: "/" + s.name + " " }));
      if (!catalog.value) {
        setSt({ kind: "skill", items: build(), sel: 0, from, to: at, loading: true });
        await ensureCatalog();
        if (my !== seq.current) return;
      }
      const items = build();
      return setSt(items.length ? { kind: "skill", items, sel: 0, from, to: at } : null);
    }
    if ((m = pre.match(/(?:^|\s)@(\S*)$/))) {
      const token = m[1];
      const base = expandHome(cwd()).replace(/\/$/, "");
      const full = token.startsWith("/") ? token : token.startsWith("~") ? expandHome(token.replace(/^~(?!\/)/, "~/")) : `${base}/${token}`;
      const cut = full.lastIndexOf("/"), dir = full.slice(0, cut) || "/", prefix = full.slice(cut + 1).toLowerCase();
      const entries = await fsList(dir).catch(() => null);
      if (my !== seq.current) return;
      const items: Item[] = (entries || [])
        .filter((e) => e.name.toLowerCase().startsWith(prefix) && (prefix.startsWith(".") || !e.name.startsWith(".")))
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
        .slice(0, 50)
        .map((e) => {
          const path = (dir === "/" ? "" : dir) + "/" + e.name;
          return { label: e.name + (e.dir ? "/" : ""), desc: e.dir ? "pasta" : size(e.size), value: "@" + path + (e.dir ? "/" : " "), keep: e.dir, dir: e.dir };
        });
      return setSt(items.length ? { kind: "path", items, sel: 0, from: at - token.length - 1, to: at, dir } : null);
    }
    close();
  };

  const pick = (i: number) => {
    const st = cur.current;
    const el = ta.current; if (!el || !st) return;
    const it = st.items[i]; if (!it) return;
    const v = el.value, nv = v.slice(0, st.from) + it.value + v.slice(st.to), pos = st.from + it.value.length;
    el.value = nv; el.setSelectionRange(pos, pos); setText(nv); el.focus();
    if (it.keep) update(); else close();
  };

  /** Devolve true se a tecla foi usada pela lista. */
  const onKeyDown = (e: KeyboardEvent) => {
    const st = cur.current;
    if (!st || !st.items.length) return false;
    const n = st.items.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setSt({ ...st, sel: (st.sel + (e.key === "ArrowDown" ? 1 : -1) + n) % n }); return true; }
    if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") { e.preventDefault(); pick(st.sel); return true; }
    if (e.key === "Escape") { e.preventDefault(); close(); return true; }
    return false;
  };

  const open = !!st && (st.items.length > 0 || !!st.loading);
  const a11y = {
    role: "combobox" as any, "aria-autocomplete": "list" as const, "aria-expanded": open, "aria-controls": listId,
    "aria-activedescendant": open && st!.items.length ? `${listId}-${st!.sel}` : undefined,
  };
  const el = open ? <AcList id={listId} st={st!} pick={pick} hover={(i) => cur.current && setSt({ ...cur.current, sel: i })} /> : null;
  return { update, close, onKeyDown, open, el, a11y };
}

function AcList({ id, st, pick, hover }: { id: string; st: State; pick: (i: number) => void; hover: (i: number) => void }) {
  const ul = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => { ul.current?.querySelector<HTMLElement>(`[aria-selected="true"]`)?.scrollIntoView({ block: "nearest" }); }, [st.sel, st.items]);
  // Itens com o visual do ListItem do kit (classes u-li), mas em <li role=option>: o foco fica no campo.
  // Toque no celular: pointerdown sem tirar o foco do campo (o teclado não fecha).
  const down = (e: PointerEvent, i: number) => { e.preventDefault(); if (e.pointerType === "mouse" && e.button !== 0) return; pick(i); };
  return (
    <div class={`ac ac-${st.kind}`}>
      <div class="ac-h"><em>{st.kind === "skill" ? "Skills e comandos" : tilde(st.dir === "/" ? "/" : st.dir + "/")}</em><span><kbd>↑↓</kbd> <kbd>Tab</kbd> escolhe · <kbd>Esc</kbd></span></div>
      <ul id={id} role="listbox" ref={ul} aria-label={st.kind === "skill" ? "Skills" : "Caminhos"}>
        {st.items.map((it, i) => (
          <li key={it.value} id={`${id}-${i}`} role="option" aria-selected={i === st.sel} class={`u-li ${i === st.sel ? "u-on" : ""}`}
            onPointerDown={(e) => down(e, i)}
            onPointerMove={(e) => { if (e.pointerType === "mouse" && i !== st.sel) hover(i); }}>
            {st.kind === "path" && <span class="u-li-lead"><Icon n={it.dir ? "folder" : "doc"} size={16} /></span>}
            <span class="u-li-main"><span class="u-li-t">{it.label}</span>{st.kind === "skill" && it.desc && <span class="u-li-s">{it.desc}</span>}</span>
            {st.kind === "path" && <span class="u-li-meta">{it.desc}</span>}
          </li>
        ))}
        {st.loading && <li class="ac-wait" aria-disabled="true"><Spinner />{st.items.length ? "carregando o resto…" : "carregando skills…"}</li>}
      </ul>
    </div>
  );
}
