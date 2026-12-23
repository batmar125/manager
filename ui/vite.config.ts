import { defineConfig } from "vite";
import preact from "@preact/preset-vite";

// Build vai para public/v3 e é servido pelo server.mjs em /v3 (mesmo login). Dev: `npm run dev` com proxy para a 7777.
export default defineConfig({
  base: "/v3/",
  plugins: [preact()],
  // Pacote SSR autossuficiente (o server.mjs importa public/v3-ssr/entry-server.js sem depender de ui/node_modules).
  ssr: { noExternal: true },
  build: { outDir: "../public/v3", emptyOutDir: true, target: "es2022", cssCodeSplit: true, sourcemap: false },
  server: { port: Number(process.env.PORT || 5173), host: "127.0.0.1", proxy: Object.fromEntries(["/api", "/vendor", "/fila", "/eu", "/metas", "/sw.js"].map((k) => [k, process.env.MGR_TARGET || "http://127.0.0.1:7790"])) },
});
