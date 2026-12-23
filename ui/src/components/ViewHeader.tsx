import type { ComponentChildren } from "preact";
import { drawer, go } from "../lib/store";
import { IconButton } from "../ui";

// Cabeçalho padrão de TODAS as telas (chat, central, arquivos, terminal, WhatsApp, agenda, pessoas):
// [menu no celular] título/subtítulo … ações (children) [fechar → chat].
// `back` troca o fechar por voltar (telas de detalhe no celular); `close={false}` some com ele (o próprio chat).
export function ViewHeader({ title, sub, children, back, close = true, onTitleDblClick }: {
  title: ComponentChildren; sub?: ComponentChildren; children?: ComponentChildren; back?: () => void; close?: boolean; onTitleDblClick?: () => void;
}) {
  return (
    <header class="ch">
      {back ? <IconButton icon="back" label="Voltar" onClick={back} /> : <IconButton icon="menu" label="Conversas e telas" mobileOnly onClick={() => (drawer.value = true)} />}
      <div class="ch-t" onDblClick={onTitleDblClick}><b>{title}</b>{sub != null && sub !== "" && <span class="muted">{sub}</span>}</div>
      {children}
      {close && !back && <IconButton icon="x" label="Voltar ao chat" onClick={() => go("chat")} />}
    </header>
  );
}
