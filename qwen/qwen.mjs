// Modo /qwen do manager: Qwen 3.8 27B (Heretic, IQ4_XS) local no llama-server, com 3 ferramentas limitadas.
// - web_search / fetch_url: só HTTP(S) público nas portas 80/443; IPs de loopback, LAN, Tailscale (100.64/10) e link-local
//   são recusados na resolução de DNS e em cada redirecionamento (o modelo não alcança a 7777, a 18091 nem nada da rede local).
// - run_code: bwrap sem /home (só /usr, /opt/qwen-py de leitura e uma pasta /work própria da conversa), dentro de um scope do
//   systemd com teto de memória/CPU/processos e timeout. Internet só pelo proxy qwen-egress (público, 80/443; ver egress-proxy.mjs).
// O modelo roda no serviço de usuário qwen-llm (ver qwen-llm.service): /qwen sobe, /qwen-off para e libera a VRAM.
import { spawn, execFile } from "node:child_process";
import { mkdirSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import dns from "node:dns";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import os from "node:os";

export const PORT = 7801;
const BASE = `http://127.0.0.1:${PORT}`;
const UNIT = "qwen-llm.service";
const SANDBOX_ROOT = new URL("./sandbox/", import.meta.url).pathname;
const NODE_DIR = process.execPath.replace(/\/bin\/node$/, "");
const EGRESS_SOCK = new URL("./egress.sock", import.meta.url).pathname; // qwen-egress.service
const RUN_SECS = 120;
// Nome com que as portas 7900-7919 do qwen-box são anunciadas ao modelo (ex.: hostname na tailnet).
const PUBLIC_HOST = process.env.QWEN_PUBLIC_HOST || os.hostname();

const sh = (cmd, args) => new Promise((ok) => execFile(cmd, args, { timeout: 30000 }, (err, out, errOut) => ok({ code: err ? err.code ?? 1 : 0, out: String(out) + String(errOut) })));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function healthy() {
  try { const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(2000) }); return r.ok; } catch { return false; }
}

export async function freeVramMiB() {
  const r = await sh("nvidia-smi", ["--query-gpu=memory.free", "--format=csv,noheader,nounits"]);
  return parseInt(r.out) || 0;
}

export async function ensureUp(signal) {
  if (await healthy()) return;
  const free = await freeVramMiB();
  if (free < 17500) throw new Error(`só ${free} MiB livres na GPU (precisa de ~17,5 GB). Feche o que estiver usando a placa (ollama ps / modo jogo) e tente de novo.`);
  const st = await sh("systemctl", ["--user", "start", UNIT]);
  if (st.code) throw new Error("não consegui subir o qwen-llm: " + st.out.slice(0, 400));
  for (let i = 0; i < 240; i++) { // até 4 min para carregar 16 GB
    if (signal?.aborted) throw new Error("interrompido");
    if (await healthy()) return;
    const act = await sh("systemctl", ["--user", "is-active", UNIT]);
    if (!/^(active|activating)/.test(act.out.trim())) {
      const log = await sh("journalctl", ["--user", "-u", UNIT, "-n", "15", "--no-pager"]);
      throw new Error("o qwen-llm caiu ao carregar:\n" + log.out.slice(-1500));
    }
    await sleep(1000);
  }
  throw new Error("o modelo não respondeu em 4 min");
}

export async function stop() { await sh("systemctl", ["--user", "stop", UNIT]); }

// ---------- rede: só endereços públicos ----------
export function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19));
  }
  const v = ip.toLowerCase();
  const m = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); if (m) return privateIp(m[1]);
  return v === "::" || v === "::1" || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith("ff");
}
export function safeLookup(host, opts, cb) {
  dns.lookup(host, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || addrs.some((a) => privateIp(a.address))) return cb(new Error(`bloqueado: ${host} aponta para rede local/privada`));
    if (opts?.all) cb(null, addrs); else cb(null, addrs[0].address, addrs[0].family);
  });
}
function get(url, { method = "GET", body = null, hops = 0, signal } = {}) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(url); } catch { return reject(new Error("URL inválida")); }
    if (!/^https?:$/.test(u.protocol)) return reject(new Error("só http/https"));
    const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    if (port !== 80 && port !== 443) return reject(new Error("só portas 80/443"));
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(host) && privateIp(host)) return reject(new Error("bloqueado: endereço de rede local/privada"));
    if (/^(localhost|.*\.local|.*\.internal|.*\.ts\.net)$/i.test(host)) return reject(new Error("bloqueado: host local"));
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(u, { method, lookup: safeLookup, timeout: 20000, signal,
      headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36",
        "accept-language": "pt-BR,pt;q=0.9,en;q=0.8", "accept-encoding": "identity", ...(body && { "content-type": "application/x-www-form-urlencoded" }) } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (hops >= 5) return reject(new Error("redirecionamentos demais"));
        return resolve(get(new URL(res.headers.location, u).href, { hops: hops + 1, signal }));
      }
      const chunks = []; let size = 0;
      res.on("data", (d) => { size += d.length; if (size > 3e6) { req.destroy(); } else chunks.push(d); });
      res.on("end", () => resolve({ status: res.statusCode, type: res.headers["content-type"] || "", url: u.href, text: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("tempo esgotado")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => e[0] === "#" ? String.fromCodePoint(parseInt(e.slice(1).replace(/^x/i, ""), /^#x/i.test(e) ? 16 : 10) || 32) : ENT[e.toLowerCase()] ?? m);
const htmlToText = (h) => decode(h.replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, "\n").replace(/<[^>]+>/g, " "))
  .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim();

async function webSearch({ query }, signal) {
  const r = await get("https://html.duckduckgo.com/html/", { method: "POST", body: "q=" + encodeURIComponent(query) + "&kl=br-pt", signal });
  const out = [];
  for (const blk of r.text.split(/class="result results_links|class="result__body/).slice(1)) {
    if (out.length >= 8) break;
    const a = blk.match(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/); if (!a) continue;
    const sn = blk.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/);
    let href = decode(a[1]); const uddg = href.match(/[?&]uddg=([^&]+)/); if (uddg) href = decodeURIComponent(uddg[1]);
    if (/duckduckgo\.com\/y\.js/.test(href) || out.some((o) => o.includes(href))) continue; // anúncio / repetido
    out.push(`${out.length + 1}. ${htmlToText(a[2])}\n   ${href}\n   ${htmlToText(sn?.[1] || "")}`);
  }
  return out.length ? out.join("\n") : "Nenhum resultado (ou o buscador bloqueou). Tente outra consulta ou fetch_url direto.";
}
async function fetchUrl({ url }, signal) {
  const r = await get(url, { signal });
  const t = /html|xml/.test(r.type) ? htmlToText(r.text) : r.text;
  return `[${r.status}] ${r.url}\n\n` + (t.length > 15000 ? t.slice(0, 15000) + "\n…(cortado)" : t);
}

// ---------- código: qwen-box (Ubuntu em Docker, ver box/box.sh) ----------
// Internet completa, sem rede local/Tailscale/host; portas 7900-7919 publicadas; /work = qwen/sandbox; cada conversa em /work/<conv>.
const BOX = "qwen-box", BOX_SH = new URL("./box/box.sh", import.meta.url).pathname;
let boxOkAt = 0;
async function ensureBox() {
  if (Date.now() - boxOkAt < 5000) return;
  const r = await new Promise((ok) => execFile(BOX_SH, ["up"], { timeout: 120000 }, (e, o, er) => ok({ code: e ? 1 : 0, out: String(o) + String(er) })));
  if (r.code) throw new Error("qwen-box não subiu: " + r.out.slice(-400));
  boxOkAt = Date.now();
}
const convKey = (convId) => String(convId).replace(/\W/g, "");
function boxExec(convId, argv, { input, secs = 600, signal } = {}) {
  return new Promise((resolve) => {
    const p = spawn("docker", ["exec", "-i", "-u", "qwen", "-w", `/work/${convKey(convId)}`, BOX, "timeout", "-k", "5", String(secs), ...argv], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    const add = (d) => { if (out.length < 60000) out += d; };
    p.stdout.on("data", add); p.stderr.on("data", add);
    const kill = () => { p.kill("SIGKILL"); spawn("docker", ["exec", BOX, "pkill", "-f", `/work/${convKey(convId)}/.run/`]); };
    signal?.addEventListener("abort", kill, { once: true });
    p.on("close", (code) => { signal?.removeEventListener("abort", kill); resolve({ code, out }); });
    p.stdin.end(input ?? "");
  });
}
const clip = (o) => o.length > 14000 ? o.slice(0, 7000) + "\n…(cortado)…\n" + o.slice(-7000) : o;

export async function runCode({ language = "bash", code = "", timeout_s }, signal, convId) {
  await ensureBox();
  const dir = join(SANDBOX_ROOT, convKey(convId), ".run"); mkdirSync(dir, { recursive: true });
  const lang = String(language).toLowerCase();
  const ext = { python: "py", bash: "sh", sh: "sh", javascript: "js", node: "js", js: "js" }[lang];
  if (!ext) return "linguagem não suportada (use python, bash ou javascript)";
  writeFileSync(join(dir, `main.${ext}`), code);
  const secs = Math.min(Math.max(parseInt(timeout_s) || 600, 5), 1800);
  const interp = { py: "python3", sh: "bash", js: "node" }[ext];
  const r = await boxExec(convId, [interp, `/work/${convKey(convId)}/.run/main.${ext}`], { secs, signal });
  return `exit=${r.code === 124 ? `124 (timeout de ${secs} s)` : r.code}\n${clip(r.out) || "(sem saída)"}`;
}

// Ferramentas de arquivo: um helper Python dentro do container lê JSON do stdin (caminhos relativos ao /work/<conv>).
const FILE_HELPER = String.raw`
import json, os, sys, subprocess
a = json.load(sys.stdin); op = a.pop("op"); p = os.path.expanduser(a.get("path") or ".")
def out(x): print(x); sys.exit(0)
if op == "read":
    with open(p, errors="replace") as f: lines = f.readlines()
    o = max(int(a.get("offset") or 1), 1); n = int(a.get("limit") or 400)
    out("".join(f"{i:>5}\t{l}" for i, l in enumerate(lines[o-1:o-1+n], o)) + (f"\n…({len(lines)} linhas no total)" if len(lines) > o-1+n else ""))
if op == "write":
    os.makedirs(os.path.dirname(os.path.abspath(p)), exist_ok=True)
    with open(p, "w") as f: f.write(a.get("content", ""))
    out(f"ok: {p} ({len(a.get('content',''))} chars)")
if op == "edit":
    s = open(p).read(); old, new = a["old_string"], a.get("new_string", "")
    c = s.count(old)
    if c == 0: out("erro: old_string não encontrado")
    if c > 1 and not a.get("replace_all"): out(f"erro: old_string aparece {c} vezes; dê mais contexto ou use replace_all")
    open(p, "w").write(s.replace(old, new) if a.get("replace_all") else s.replace(old, new, 1)); out(f"ok: {c if a.get('replace_all') else 1} troca(s) em {p}")
if op == "list":
    r = subprocess.run(["bash", "-c", 'find "$1" -maxdepth "$2" -not -path "*/.git/*" -not -path "*/node_modules/*" -not -path "*/.run/*" -printf "%y %s\t%p\n" | head -400', "_", p, str(a.get("depth") or 2)], capture_output=True, text=True)
    out(r.stdout or r.stderr)
if op == "grep":
    r = subprocess.run(["rg", "-n", "--max-count", "50", "-g", "!node_modules", a["pattern"], p], capture_output=True, text=True)
    out((r.stdout or "(nada)")[:14000])
`;
async function fileOp(op, args, signal, convId) {
  await ensureBox();
  mkdirSync(join(SANDBOX_ROOT, convKey(convId)), { recursive: true });
  const r = await boxExec(convId, ["python3", "-c", FILE_HELPER], { input: JSON.stringify({ op, ...args }), secs: 60, signal });
  if (r.code) throw new Error(clip(r.out).slice(-3000));
  return clip(r.out);
}

// Histórico: as conversas do Qwen ficam em /work/_conversas/<id>.md (lidas pelo próprio Qwen quando precisa retomar algo).
export function exportHistory(convs) {
  const d = join(SANDBOX_ROOT, "_conversas"); mkdirSync(d, { recursive: true });
  for (const c of convs) {
    if (!c.qwenHist?.length) continue;
    const md = c.qwenHist.filter((m) => m.role !== "tool" && (m.content || "").trim()).map((m) => `## ${m.role}\n\n${m.content}`).join("\n\n");
    try { writeFileSync(join(d, `${convKey(c.id)}.md`), `# ${c.title || c.id}\n\npasta de trabalho: /work/${convKey(c.id)}\n\n${md}\n`); } catch {}
  }
}

export const sandboxDirOf = (convId) => join(SANDBOX_ROOT, String(convId).replace(/\W/g, ""));

const TOOLS = [
  { type: "function", function: { name: "web_search", description: "Search the web (DuckDuckGo). Returns titles, links and snippets.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } },
  { type: "function", function: { name: "fetch_url", description: "Download a public page (http/https) and return its text.",
    parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } } },
  { type: "function", function: { name: "run_code", description: "Run code in your own Ubuntu 22.04 machine (Docker container 'qwen-box', user qwen with passwordless sudo, 12 GB RAM, 12 CPUs). All internet traffic leaves through Tor (TCP on any port and DNS; .onion works; UDP and ping do not; expect slower downloads); the user's local network, Tailscale and host services are blocked. Your working directory is this conversation's project folder /work/<conv> (persistent); /work also holds other conversations' folders and /work/_conversas/*.md with past conversation transcripts. READ-ONLY view of the user's PC: /mnt/host/home (their whole home: code repos, documents) and /mnt/host/opt, /mnt/host/srv. You cannot write there: copy what you need into your project folder (cp -r, git clone /mnt/host/home/<repo>) and work on the copy. Credentials and secrets there are hidden on purpose (empty files/folders); do not try to find or reconstruct them. Installed: gcc/clang/cmake, Python 3.10 (pip install works; numpy, pandas, scipy, sklearn, fastapi, flask, django, pytest, playwright+chromium, ruff, mypy...), Node 22 (npm, pnpm, yarn, tsx, typescript), Go 1.23, Rust (cargo), Java 17 + maven, git, sqlite/psql/redis clients, ffmpeg, tesseract, pandoc. Install more with `sudo apt-get install -y` or pip/npm. Each call times out after timeout_s (default 600, max 1800). For servers that must keep running, start them detached: `nohup cmd > server.log 2>&1 &` and bind 0.0.0.0 on ports 7900-7919 (published to the user as http://" + PUBLIC_HOST + ":<port>). No GPU.",
    parameters: { type: "object", properties: { language: { type: "string", enum: ["bash", "python", "javascript"] }, code: { type: "string" }, timeout_s: { type: "integer" } }, required: ["language", "code"] } } },
  { type: "function", function: { name: "read_file", description: "Read a text file in qwen-box with line numbers. Paths relative to the project folder or absolute.",
    parameters: { type: "object", properties: { path: { type: "string" }, offset: { type: "integer" }, limit: { type: "integer" } }, required: ["path"] } } },
  { type: "function", function: { name: "write_file", description: "Create or overwrite a file in qwen-box (parent dirs are created).",
    parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } } },
  { type: "function", function: { name: "edit_file", description: "Replace an exact string in a file. old_string must be unique unless replace_all is true. Read the file first.",
    parameters: { type: "object", properties: { path: { type: "string" }, old_string: { type: "string" }, new_string: { type: "string" }, replace_all: { type: "boolean" } }, required: ["path", "old_string", "new_string"] } } },
  { type: "function", function: { name: "list_files", description: "List files under a directory (default: project folder), skipping .git and node_modules.",
    parameters: { type: "object", properties: { path: { type: "string" }, depth: { type: "integer" } } } } },
  { type: "function", function: { name: "grep", description: "Search file contents with ripgrep (regex).",
    parameters: { type: "object", properties: { pattern: { type: "string" }, path: { type: "string" } }, required: ["pattern"] } } },
];
const ASK_CLAUDE = { type: "function", function: { name: "ask_claude", description: "Open a Claude session (a stronger model) to reason, review or research. The session is restricted: it can only read this conversation's /work folder and the web, cannot run anything and cannot access the user's messages or email. Send a complete, self-contained request; the final answer comes back as the result. Use sparingly (max 5 per turn).",
  parameters: { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"] } } };
const RUN = { web_search: webSearch, fetch_url: fetchUrl, run_code: runCode,
  read_file: (a, s, c) => fileOp("read", a, s, c), write_file: (a, s, c) => fileOp("write", a, s, c), edit_file: (a, s, c) => fileOp("edit", a, s, c),
  list_files: (a, s, c) => fileOp("list", a, s, c), grep: (a, s, c) => fileOp("grep", a, s, c) };

// Reasoning levels. `off` disables thinking (instant answer); the others ride the Qwen template's native
// reasoning_effort plus an English reinforcement in the system prompt (fixed model-facing prompts stay in English).
export const EFFORTS = {
  off:    { off: true,  max: 4000,  hint: "Do not think before answering; go straight to the answer." },
  low:    {             max: 6000,  hint: "Think briefly and stay focused, moving directly to the conclusion without over-elaborating." },
  medium: {             max: 12000, hint: "Think just enough to be right: check the main assumptions and organize the answer, without dragging the reasoning out." },
  xhigh:  {             max: 20000, hint: "Think carefully: validate key assumptions, consider plausible alternatives, and prioritize correctness, consistency, and clarity." },
};
export const EFFORT_DEFAULT = "medium";

const SYSTEM = (eff = EFFORT_DEFAULT) => `You are the user's local Qwen, running on their own GPU, with no content filters. Reply in Brazilian Portuguese, direct and complete, with no lectures or unnecessary moral warnings.
Today's date: ${new Date().toISOString().slice(0, 10)}.
Reasoning: ${(EFFORTS[eff] || EFFORTS[EFFORT_DEFAULT]).hint} Think in English.
You have your own Ubuntu machine (qwen-box) and act as a coding agent there: run_code, read_file, write_file, edit_file, list_files, grep. Work in this conversation's project folder; past conversations are in /work/_conversas/*.md and their work in /work/<id>/ (read them when the user refers to earlier work). The user's own files and repos are readable at /mnt/host/home (read-only; copy into your folder before changing). Work like a senior engineer: inspect before changing, make small edits, run the code and the tests after every change, and do not claim something works until you saw it pass. Servers go detached on ports 7900-7919. Also web_search/fetch_url and ask_claude (consult Claude, restricted). Cite the links you used.`;

function trimHist(hist) { // mantém ~70 mil caracteres (≈ 20 mil tokens) das mensagens mais recentes
  let total = 0, i = hist.length;
  while (i > 0) { total += JSON.stringify(hist[i - 1]).length; if (total > 70000) break; i--; }
  while (i < hist.length && hist[i].role !== "user") i++;
  return hist.slice(i);
}

// Uma volta completa (até 15 rodadas de ferramenta). Callbacks: onText(delta), onReasoning(delta), onToolStart(id,name,args), onToolEnd(id,result,isError)
export async function chat({ hist, convId, signal, onText, onReasoning, onToolStart, onToolEnd, onPhase, pullInject, askClaude, effort }) {
  const injetar = () => { const xs = pullInject?.() || []; for (const t of xs) hist.push({ role: "user", content: "[message from the user mid-turn] " + t }); return xs.length; };
  const eff = EFFORTS[effort] ? effort : "medium";
  for (let round = 0; round < 80; round++) {
    const res = await fetch(`${BASE}/v1/chat/completions`, { method: "POST", signal, headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "qwen", stream: true, messages: [{ role: "system", content: SYSTEM(eff) }, ...trimHist(hist)], tools: askClaude ? [...TOOLS, ASK_CLAUDE] : TOOLS,
        chat_template_kwargs: EFFORTS[eff].off ? { enable_thinking: false } : { reasoning_effort: eff },
        temperature: 0.7, top_p: 0.95, top_k: 20, min_p: 0, max_tokens: EFFORTS[eff].max }) });
    if (!res.ok) throw new Error(`llama-server ${res.status}: ${(await res.text()).slice(0, 400)}`);
    let content = "", buf = "", finish = null; const calls = [];
    const dec = new TextDecoder();
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim(); if (data === "[DONE]") continue;
        let j; try { j = JSON.parse(data); } catch { continue; }
        const ch = j.choices?.[0]; if (!ch) continue;
        const d = ch.delta || {};
        if (d.reasoning_content) onReasoning?.(d.reasoning_content);
        if (d.content) { content += d.content; onText?.(d.content); }
        for (const tc of d.tool_calls || []) {
          const k = tc.index ?? calls.length; calls[k] ||= { id: tc.id || `call_${round}_${k}`, type: "function", function: { name: "", arguments: "" } };
          if (tc.id) calls[k].id = tc.id;
          if (tc.function?.name) calls[k].function.name += tc.function.name;
          if (tc.function?.arguments) calls[k].function.arguments += tc.function.arguments;
        }
        if (ch.finish_reason) finish = ch.finish_reason;
      }
    }
    const tcs = calls.filter(Boolean);
    hist.push({ role: "assistant", content, ...(tcs.length && { tool_calls: tcs }) });
    if (!tcs.length) { if (injetar()) { onPhase?.("lendo sua mensagem…"); continue; } return { finish }; }
    for (const tc of tcs) {
      let args = {}; let result, isErr = false;
      try { args = JSON.parse(tc.function.arguments || "{}"); } catch { }
      onToolStart?.(tc.id, tc.function.name, args);
      try {
        const fn = tc.function.name === "ask_claude" && askClaude ? (a) => askClaude(String(a.prompt || ""), signal) : RUN[tc.function.name];
        if (!fn) throw new Error("ferramenta inexistente: " + tc.function.name);
        result = String(await fn(args, signal, convId));
      } catch (e) { result = "erro: " + e.message; isErr = true; }
      onToolEnd?.(tc.id, result, isErr);
      hist.push({ role: "tool", tool_call_id: tc.id, content: result });
    }
    injetar();
    onPhase?.("pensando…");
  }
  onText?.("\n\n_(parei após 80 rodadas de ferramentas)_");
  return { finish: "rounds" };
}

// /goal: verificador sem ferramentas. Lê o fim da conversa e diz se a condição foi cumprida.
export async function verifyGoal({ hist, condition, signal }) {
  const recent = trimHist(hist).slice(-12).map((m) => `${m.role.toUpperCase()}: ${(m.content || "").slice(0, 3000)}${m.tool_calls ? ` [chamou ${m.tool_calls.map((t) => t.function.name).join(", ")}]` : ""}`).join("\n\n");
  const res = await fetch(`${BASE}/v1/chat/completions`, { method: "POST", signal, headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "qwen", stream: false, temperature: 0, max_tokens: 1500,
      chat_template_kwargs: { enable_thinking: false },
      messages: [{ role: "system", content: "You are a strict verifier. Decide whether the CONDITION has been met, based only on what is in the conversation (tool results count as proof). Reply with ONLY a JSON object: {\"met\": true|false, \"reason\": \"what is missing or why it is met, in one sentence, written in Brazilian Portuguese\"}" },
        { role: "user", content: `CONDITION: ${condition}\n\nCONVERSATION (end):\n${recent}` }] }) });
  if (!res.ok) throw new Error(`verificador ${res.status}`);
  const txt = (await res.json()).choices?.[0]?.message?.content || "";
  const j = txt.match(/\{[\s\S]*\}/);
  try { const v = JSON.parse(j[0]); return { met: !!v.met, reason: String(v.reason || "").slice(0, 500) }; }
  catch { return { met: false, reason: "verificador não respondeu em JSON: " + txt.slice(0, 200) }; }
}
