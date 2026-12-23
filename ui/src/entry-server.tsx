import { renderToString } from "preact-render-to-string";
import { App } from "./components/App";
import { seedState, type Initial } from "./lib/store";

// Chamado pelo server.mjs a cada página: mesmo App do cliente, a partir do estado do servidor.
export function render(state: Initial): string {
  seedState(state);
  return renderToString(<App />);
}
