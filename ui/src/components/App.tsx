import { lazy, Suspense } from "preact/compat";
import { useEffect, useState } from "preact/hooks";
import { drawer, view, toastMsg, connect, online, unreadCount, runningCount } from "../lib/store";
import { Sidebar } from "./Sidebar";
import { ConvView } from "./ConvView";
import { Central } from "./Central";
import { isBrowser } from "../lib/env";

// Telas secundárias só baixam quando abertas (o chat carrega sozinho, leve).
const Files = lazy(() => import("./Files"));
const Terminal = lazy(() => import("./Terminal"));
const Whats = lazy(() => import("./Whats"));
const Agenda = lazy(() => import("./Agenda"));
const Pessoas = lazy(() => import("./Pessoas"));

export function App() {
  useEffect(() => {
    connect();
  }, []);
  useEffect(() => {
    const n = unreadCount.value; document.title = `${runningCount.value ? "● " : ""}${n ? `(${n}) ` : ""}Manager`;
  }, [unreadCount.value, runningCount.value]);
  const v = view.value;
  return (
    <div class={`app ${drawer.value ? "drawer" : ""}`}>
      <Sidebar />
      <div class="scrim side-scrim" onClick={() => (drawer.value = false)} />
      <main>
        {v === "chat" ? <ConvView /> : v === "central" ? <Central />
          // Telas secundárias: o servidor manda o esqueleto (o mesmo do fallback) e o navegador baixa a tela.
          : !isBrowser ? <Loading /> : (
            <Suspense fallback={<Loading />}>
              {v === "files" ? <Files /> : v === "term" ? <Terminal /> : v === "wa" ? <Whats /> : v === "agenda" ? <Agenda /> : <Pessoas />}
            </Suspense>
          )}
      </main>
      <WaQr />
      {!online.value && <div class="offline">reconectando…</div>}
      {toastMsg.value && <div class="toast" role="status">{toastMsg.value}</div>}
    </div>
  );
}

const Loading = () => <div class="skeleton pad" aria-busy="true"><i /><i /></div>;

// WhatsApp caiu: o QR de pareamento aparece por cima de qualquer tela (como na v2) e some ao conectar.
function WaQr() {
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try { const r = await (await fetch("/api/wa/qr")).json(); if (alive) setQr(r.precisa ? r.img : null); } catch {}
    };
    tick(); const h = setInterval(tick, qr ? 5000 : 30000);
    return () => { alive = false; clearInterval(h); };
  }, [!!qr]);
  if (!qr) return null;
  return (
    <div class="qr-over" role="dialog" aria-label="Parear WhatsApp">
      <div class="qr-card"><b>WhatsApp desconectado</b><p class="muted">WhatsApp no celular → Aparelhos conectados → Conectar aparelho.</p><img src={qr} alt="QR de pareamento" width={260} height={260} /></div>
    </div>
  );
}
