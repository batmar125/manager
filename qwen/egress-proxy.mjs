// Proxy de saída do sandbox do /qwen (run_code). Escuta num socket unix que é montado dentro do bwrap; lá dentro um socat
// expõe 127.0.0.1:3128 e HTTP(S)_PROXY aponta para ele. Só deixa passar internet pública nas portas 80/443: o host é resolvido
// aqui e a conexão vai para o IP já checado (sem DNS rebinding). Loopback, LAN, Tailscale, link-local e multicast são recusados.
import http from "node:http";
import net from "node:net";
import { unlinkSync, chmodSync } from "node:fs";
import { privateIp, safeLookup } from "./qwen.mjs";

const SOCK = new URL("./egress.sock", import.meta.url).pathname;
const PORTS = new Set([80, 443]);
const LOCAL = /^(localhost|.*\.local|.*\.internal|.*\.ts\.net|.*\.localhost)$/i;
const log = (...a) => console.log(new Date().toISOString(), ...a);

function check(host, port) {
  host = String(host || "").replace(/^\[|\]$/g, "");
  if (!host) return "host vazio";
  if (!PORTS.has(port)) return `porta ${port} não liberada (só 80/443)`;
  if (LOCAL.test(host)) return "host local bloqueado";
  if (net.isIP(host) && privateIp(host)) return "endereço de rede local/privada bloqueado";
  return null;
}
const resolve = (host) => new Promise((ok, ko) => safeLookup(host.replace(/^\[|\]$/g, ""), {}, (e, addr) => e ? ko(e) : ok(addr)));

const srv = http.createServer(async (req, res) => { // HTTP simples com URL absoluta
  let u; try { u = new URL(req.url); } catch { res.writeHead(400).end("proxy: URL absoluta esperada\n"); return; }
  const port = u.port ? Number(u.port) : 80;
  const why = u.protocol !== "http:" ? "só http:// em proxy simples" : check(u.hostname, port);
  if (why) { log("NEGADO", req.method, u.href, why); res.writeHead(403).end(`proxy do sandbox: ${why}\n`); return; }
  const headers = { ...req.headers }; delete headers["proxy-connection"]; delete headers["proxy-authorization"];
  const up = http.request({ host: u.hostname, port, path: u.pathname + u.search, method: req.method, headers, lookup: safeLookup, timeout: 60000 }, (r) => {
    res.writeHead(r.statusCode, r.headers); r.pipe(res);
  });
  up.on("timeout", () => up.destroy(new Error("tempo esgotado")));
  up.on("error", (e) => { log("ERRO", u.href, e.message); if (!res.headersSent) res.writeHead(502); res.end(`proxy do sandbox: ${e.message}\n`); });
  log("HTTP", req.method, u.href);
  req.pipe(up);
});

srv.on("connect", async (req, sock, head) => { // HTTPS (CONNECT host:443)
  const m = String(req.url).match(/^\[?([^\]]+?)\]?:(\d+)$/);
  const host = m?.[1], port = Number(m?.[2]);
  const why = m ? check(host, port) : "CONNECT inválido";
  if (why) { log("NEGADO CONNECT", req.url, why); sock.end(`HTTP/1.1 403 Forbidden\r\n\r\nproxy do sandbox: ${why}\n`); return; }
  let ip; try { ip = await resolve(host); } catch (e) { log("NEGADO CONNECT", req.url, e.message); sock.end(`HTTP/1.1 403 Forbidden\r\n\r\nproxy do sandbox: ${e.message}\n`); return; }
  const up = net.connect({ host: ip, port, timeout: 30000 }, () => {
    sock.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head?.length) up.write(head);
    up.setTimeout(0); up.pipe(sock); sock.pipe(up);
  });
  up.on("timeout", () => up.destroy(new Error("tempo esgotado")));
  up.on("error", (e) => { log("ERRO CONNECT", req.url, e.message); sock.destroy(); });
  sock.on("error", () => up.destroy());
  log("CONNECT", req.url, "->", ip);
});

try { unlinkSync(SOCK); } catch {}
srv.listen(SOCK, () => { chmodSync(SOCK, 0o600); log("proxy de saída do sandbox em", SOCK); });
