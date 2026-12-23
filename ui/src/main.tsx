import { hydrate, render } from "preact";
import { App } from "./components/App";
import { seedState, type Initial } from "./lib/store";
import { parse } from "./lib/router";
import "./styles.css";

// O servidor já mandou o HTML pronto e o estado que o gerou: o cliente parte do mesmo estado e só "acorda" a página.
const el = document.getElementById("app")!;
const initial = (window as any).__SSR__ as Initial | undefined;
if (initial) { seedState(initial); hydrate(<App />, el); }
else { seedState({ route: parse(location.pathname, location.search), convs: [], terms: [], notes: [], usage: null, conv: null }); render(<App />, el); }
