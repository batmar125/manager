// Kit de componentes da UI v3. Regras (para serem previsíveis):
// 1. Toda tela usa estas peças em vez de <button>/<div> soltos com classes próprias.
// 2. Variantes são props fechadas (tipos abaixo), nunca classes livres; `class` extra só para layout (margem, flex).
// 3. Nada aqui lê o navegador durante a renderização (funciona igual no SSR).
// 4. Estados visuais vêm de props: `active`, `busy`, `disabled`, `tone`. Sem estado interno escondido.
import type { ComponentChildren, ButtonHTMLAttributes } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { createPortal } from "preact/compat";
import { Icon } from "../components/Icon";
import "./ui.css";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
type Tone = "neutral" | "primary" | "danger" | "ok";

// --- Button: ação com texto. variant = aparência; tone = significado. ---------------------------
type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "size" | "icon"> & {
  variant?: "solid" | "outline" | "ghost"; tone?: Tone; size?: "sm" | "md"; icon?: string; busy?: boolean;
  href?: string; target?: string; download?: boolean;
};
export function Button({ variant = "outline", tone = "neutral", size = "md", icon, busy, children, class: k, href, target, download, ...rest }: ButtonProps) {
  const cls = cx("u-btn", `u-${variant}`, `u-t-${tone}`, `u-${size}`, busy && "u-busy", k as string);
  const inner = <>{busy ? <span class="u-spin" aria-hidden="true" /> : icon ? <Icon n={icon} size={size === "sm" ? 14 : 16} /> : null}{children != null && <span>{children}</span>}</>;
  if (href) return <a class={cls} href={href} target={target} rel={target ? "noopener noreferrer" : undefined} download={download}>{inner}</a>;
  return <button type="button" {...(rest as any)} class={cls} disabled={busy || (rest as any).disabled} aria-busy={busy || undefined}>{inner}</button>;
}

// --- IconButton: ação só com ícone. `label` é obrigatório (vira aria-label e dica). ---------------
type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "size" | "label" | "icon"> & {
  icon: string; label: string; active?: boolean; tone?: Tone; size?: "sm" | "md"; badge?: number | string | null; mobileOnly?: boolean;
};
export function IconButton({ icon, label, active, tone = "neutral", size = "md", badge, mobileOnly, class: k, ...rest }: IconButtonProps) {
  return (
    <button type="button" {...(rest as any)} class={cx("u-ib", `u-t-${tone}`, `u-${size}`, active && "u-on", mobileOnly && "u-mob", k as string)}
      aria-label={label} title={label} aria-pressed={active ?? undefined}>
      <Icon n={icon} size={size === "sm" ? 15 : 18} />
      {badge ? <b class="u-badge">{badge}</b> : null}
    </button>
  );
}

// --- Chip: filtro/alternância ou rótulo. Com onClick vira botão; sem, é só rótulo. ------------------
export function Chip({ children, active, onClick, icon, color, count, class: k, title }: {
  children: ComponentChildren; active?: boolean; onClick?: () => void; icon?: string; color?: string; count?: number | null; class?: string; title?: string;
}) {
  const body = <>{color && <i class="u-dot" style={{ background: color }} />}{icon && <Icon n={icon} size={13} />}<span class="u-chip-l">{children}</span>{count ? <b class="u-count">{count}</b> : null}</>;
  return onClick
    ? <button type="button" class={cx("u-chip", active && "u-on", k)} aria-pressed={!!active} onClick={onClick} title={title}>{body}</button>
    : <span class={cx("u-chip", "u-static", k)} title={title}>{body}</span>;
}

// --- Segmented: escolha única entre poucas opções (abas, filtros). ----------------------------------
export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { value: T; label: string; count?: number | null; color?: string }[]; onChange: (v: T) => void; label: string;
}) {
  return (
    <div class="u-seg" role="tablist" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={o.value === value} class={cx(o.value === value && "u-on")} onClick={() => onChange(o.value)}>
          {o.color && <i class="u-dot" style={{ background: o.color }} />}{o.label}{o.count ? <b class="u-count">{o.count}</b> : null}
        </button>
      ))}
    </div>
  );
}

// --- SearchField: busca com ícone e limpar. -----------------------------------------------------
export function SearchField({ value, onInput, placeholder, onEnter, onKeyDown, inputRef, trailing }: {
  value: string; onInput: (v: string) => void; placeholder: string; onEnter?: () => void; onKeyDown?: (e: KeyboardEvent) => void;
  inputRef?: { current: HTMLInputElement | null }; trailing?: ComponentChildren;
}) {
  return (
    <label class="u-search">
      <Icon n="search" size={16} />
      <input ref={inputRef as any} value={value} placeholder={placeholder} aria-label={placeholder}
        onInput={(e) => onInput(e.currentTarget.value)}
        onKeyDown={(e) => { onKeyDown?.(e); if (e.defaultPrevented) return; if (e.key === "Escape" && value) { e.preventDefault(); onInput(""); } if (e.key === "Enter") onEnter?.(); }} />
      {value ? <button type="button" class="u-clear" aria-label="Limpar" onClick={() => onInput("")}><Icon n="x" size={14} /></button> : null}
      {trailing}
    </label>
  );
}

// --- ListItem: linha de lista clicável (conversa, chat, arquivo, pessoa). --------------------------
export function ListItem({ title, subtitle, meta, leading, trailing, active, unread, onClick, href, class: k, title_attr }: {
  title: ComponentChildren; subtitle?: ComponentChildren; meta?: ComponentChildren; leading?: ComponentChildren; trailing?: ComponentChildren;
  active?: boolean; unread?: boolean; onClick?: (e: MouseEvent) => void; href?: string; class?: string; title_attr?: string;
}) {
  const body = <>
    {leading != null && <span class="u-li-lead">{leading}</span>}
    <span class="u-li-main"><span class="u-li-t">{title}</span>{subtitle != null && subtitle !== "" && <span class="u-li-s">{subtitle}</span>}</span>
    {(meta != null || trailing != null) && <span class="u-li-meta">{meta}{trailing}</span>}
  </>;
  const cls = cx("u-li", active && "u-on", unread && "u-unread", k);
  // Com href: link de verdade (abrir em nova aba funciona); clique normal fica na mesma página.
  return href
    ? <a class={cls} href={href} title={title_attr} aria-current={active ? "page" : undefined}
        onClick={(e) => { if (onClick && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.button === 0) { e.preventDefault(); onClick(e as any); } }}>{body}</a>
    : <button type="button" class={cls} title={title_attr} aria-current={active ? "true" : undefined} onClick={onClick as any}>{body}</button>;
}

// --- Avatar: iniciais com cor estável pelo nome. ----------------------------------------------
export function Avatar({ name, size = 36, icon, src }: { name: string; size?: number; icon?: string; src?: string | null }) {
  const h = [...(name || "?")].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;
  const ini = (name || "?").replace(/[^\p{L}\p{N} ]/gu, "").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  return (
    <span class="u-av" style={{ width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.38)}px`, "--h": h } as any} aria-hidden="true">
      {src ? <img src={src} alt="" loading="lazy" /> : icon ? <Icon n={icon} size={Math.round(size / 2)} /> : ini}
    </span>
  );
}

// --- Section: título de grupo dentro de listas. -----------------------------------------------
export function Section({ title, action, children }: { title: string; action?: ComponentChildren; children: ComponentChildren }) {
  return <section class="u-sec"><h6>{title}{action && <span class="u-sec-a">{action}</span>}</h6>{children}</section>;
}

// --- EmptyState / Skeleton / Spinner ---------------------------------------------------------
export function EmptyState({ icon, title, children, action }: { icon?: string; title: string; children?: ComponentChildren; action?: ComponentChildren }) {
  return <div class="u-empty">{icon && <Icon n={icon} size={28} />}<b>{title}</b>{children && <p>{children}</p>}{action}</div>;
}
export const Skeleton = ({ rows = 3 }: { rows?: number }) => <div class="u-skel" aria-busy="true">{Array.from({ length: rows }, (_, i) => <i key={i} />)}</div>;
export const Spinner = () => <span class="u-spin" role="status" aria-label="carregando" />;

// --- Card: bloco com borda (cartões da Central, detalhe). --------------------------------------
export function Card({ children, onClick, tone, class: k }: { children: ComponentChildren; onClick?: () => void; tone?: "live" | "warn"; class?: string }) {
  return onClick
    ? <div class={cx("u-card", "u-click", tone && `u-${tone}`, k)} role="button" tabIndex={0} onClick={onClick}
        onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onClick(); } }}>{children}</div>
    : <article class={cx("u-card", tone && `u-${tone}`, k)}>{children}</article>;
}

// --- Toolbar: faixa de ações abaixo do cabeçalho (rola na horizontal no celular). ---------------
export const Toolbar = ({ children }: { children: ComponentChildren }) => <div class="u-toolbar">{children}</div>;

// --- Sheet: menu/seletor. Desktop = popover ancorado; celular = folha que sobe de baixo. -------------
// Fecha com Esc e clique fora, devolve o foco a quem abriu, setas andam entre os itens.
export function Sheet({ open, onClose, title, children, anchor }: {
  open: boolean; onClose: () => void; title?: string; children: ComponentChildren; anchor?: { current: HTMLElement | null };
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const back = document.activeElement as HTMLElement | null;
    const el = ref.current!;
    if (anchor?.current && matchMedia("(min-width: 861px)").matches) {
      const r = anchor.current.getBoundingClientRect(), w = Math.min(320, innerWidth - 16), h = el.offsetHeight;
      el.style.left = Math.max(8, Math.min(r.right - w, innerWidth - w - 8)) + "px";
      el.style.top = (r.bottom + 6 + h < innerHeight - 8 ? r.bottom + 6 : Math.max(8, r.top - h - 6)) + "px";
      el.classList.add("u-anchored");
    }
    (el.querySelector(".u-sheet-b button, .u-sheet-b [href], .u-sheet-b input") as HTMLElement | null)?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const items = [...el.querySelectorAll<HTMLElement>(".u-sheet-b button:not([disabled]), .u-sheet-b [href]")];
        const i = items.indexOf(document.activeElement as HTMLElement);
        items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus(); e.preventDefault();
      }
    };
    document.addEventListener("keydown", k, true);
    return () => { document.removeEventListener("keydown", k, true); back?.focus?.(); };
  }, [open]);
  if (!open) return null;
  return createPortal(
    <>
      <div class="u-scrim" onClick={onClose} />
      <div class="u-sheet" ref={ref} role="dialog" aria-modal="true" aria-label={title || "Menu"}>
        {title && <div class="u-sheet-h"><b>{title}</b><IconButton icon="x" label="Fechar" size="sm" onClick={onClose} /></div>}
        <div class="u-sheet-b" role="menu">{children}</div>
      </div>
    </>,
    document.body,
  );
}
// Item de menu dentro de Sheet.
export function MenuItem({ icon, children, onClick, tone, checked, hint, disabled }: {
  icon?: string; children: ComponentChildren; onClick: () => void; tone?: "danger"; checked?: boolean; hint?: string; disabled?: boolean;
}) {
  return (
    <button type="button" class={cx("u-mi", tone && `u-t-${tone}`)} role="menuitem" onClick={onClick} disabled={disabled} aria-checked={checked ?? undefined}>
      {icon ? <Icon n={icon} size={16} /> : <span class="u-mi-pad" />}
      <span class="u-mi-l">{children}{hint && <small>{hint}</small>}</span>
      {checked && <Icon n="check" size={16} />}
    </button>
  );
}
export const MenuDivider = () => <hr class="u-hr" />;
