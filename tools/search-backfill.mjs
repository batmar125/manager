// Indexa (palavras-chave + embedding) todas as conversas ainda não indexadas. Uso: node tools/search-backfill.mjs
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { createSearch } from "../search.mjs";
delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_AUTH_TOKEN;
const STATE = join(import.meta.dirname, "..", "state"), D = join(STATE, "conversations");
const convs = new Map();
for (const f of readdirSync(D).filter((f) => f.endsWith(".json"))) { try { const c = JSON.parse(readFileSync(join(D, f), "utf8")); convs.set(c.id, c); } catch {} }
const s = createSearch({ convs, running: new Map(), stateDir: STATE, claudeBin: join(homedir(), ".local/bin/claude") });
for (const c of convs.values()) s.leave(c.id);
const t = setInterval(() => { const st = s.status(); if (!st.busy && !st.pending) { console.log("fim", st); clearInterval(t); process.exit(0); } }, 4000);
