// Ícones de traço único 24×24 (os mesmos da v2).
const P: Record<string, string> = {
  chat: "M4 5h16v11H9l-5 4z", bell: "M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 20.5a2 2 0 0 0 4 0",
  plus: "M12 5v14M5 12h14", menu: "M4 7h16M4 12h16M4 17h16", search: "M11 5a6 6 0 1 0 0 12a6 6 0 1 0 0-12zM20 20l-4.5-4.5",
  up: "M12 19V5M6 11l6-6 6 6", stop: "M7 7h10v10H7z", clip: "M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8",
  mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21",
  more: "M5 12h.01M12 12h.01M19 12h.01", x: "M6 6l12 12M18 6L6 18", check: "M5 12.5l4.5 4.5L19 7",
  folder: "M3 6h7l2 2h9v11H3z", down: "M12 5v14M6 13l6 6 6-6", pin: "M9 4h6l-1 6 3 3H7l3-3zM12 13v7",
  theme: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 3v18", ext: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  doc: "M6 3h8l4 4v14H6zM14 3v4h4", send: "M3 11.5L21 4l-7.5 17-2.5-7zM11 14l10-10", target: "M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16zM12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6z",
  back: "M15 5l-7 7 7 7", refresh: "M20 11a8 8 0 0 0-14.3-4.9L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16M20 20v-4h-4", term: "M4 5h16v14H4zM7 10l3 2-3 2M12 15h5",
  wa: "M12 3.8a8.2 8.2 0 0 0-7.1 12.3L3.8 20.2l4.2-1.1A8.2 8.2 0 1 0 12 3.8zM9 9.2c.2 2.6 2.7 5.2 5.6 5.6",
  cal: "M4 5.5h16v14.5H4zM4 10h16M8.5 3.5v4M15.5 3.5v4", people: "M9 5.3a3.2 3.2 0 1 0 0 6.4a3.2 3.2 0 1 0 0-6.4zM3.5 19.5a5.5 5.5 0 0 1 11 0M16.5 5.6a3 3 0 0 1 0 5.8M17.5 14.2a5 5 0 0 1 3 5.3",
  tasks: "M5 4h14v16H5zM8.5 9l1.5 1.5L13 7.5M8.5 15l1.5 1.5 3-3M15 9.5h1M15 15.5h1", copy: "M8 8h11v12H8zM5 16V4h11",
};
export function Icon({ n, size = 18 }: { n: keyof typeof P | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d={P[n] || ""} />
    </svg>
  );
}
