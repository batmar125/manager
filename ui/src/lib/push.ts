import { api, getJSON } from "./api";
import { openConv } from "./store";

// Web push: o mesmo /sw.js da v2 (escopo "/", cobre /v3). No iPhone só funciona no app da tela inicial.
let reg: Promise<ServiceWorkerRegistration | null> | null = null;
function swReady() {
  if (!reg) reg = "serviceWorker" in navigator
    ? navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready).catch(() => null)
    : Promise.resolve(null);
  return reg;
}

// Toque numa notificação com a janela aberta: o service worker pede para abrir a conversa.
if (typeof navigator !== "undefined") navigator.serviceWorker?.addEventListener("message", (e) => { if (e.data?.type === "open-conv" && e.data.conv) openConv(e.data.conv); });

const b64url = (key: string) =>
  Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (key.length % 4)) % 4)), (ch) => ch.charCodeAt(0));

export async function pushSubscribe(test: boolean) {
  const r = await swReady();
  if (!r?.pushManager) throw new Error("este navegador não tem push (no iPhone: instale o app na tela inicial)");
  const { key } = await getJSON<{ key: string | null }>("/api/push/key");
  if (!key) throw new Error("servidor sem chave de push");
  const sub = (await r.pushManager.getSubscription()) || (await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64url(key) }));
  const res = await api("/api/push/subscribe", { subscription: sub.toJSON(), test });
  if (!res.ok) throw new Error(`servidor recusou (${res.status})`);
}

/** Pede permissão (precisa vir de um toque) e inscreve este aparelho, com notificação de teste. */
export async function enablePush() {
  if (!("Notification" in window)) throw new Error("este navegador não tem notificações");
  const p = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (p !== "granted") throw new Error("permissão negada nos ajustes do navegador");
  await pushSubscribe(true);
}
