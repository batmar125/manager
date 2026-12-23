export type ToolPart = {
  kind: "tool"; id: string; name: string; detail?: string; status: "running" | "done" | "error" | "stopped" | string;
  hasIn?: boolean; hasRes?: boolean; sub?: number; subLast?: string | null; nlog?: number;
  input?: string; result?: string; log?: LogEntry[];
};
export type LogEntry = { t: "text"; text: string } | { t: "tool"; id: string; name: string; detail?: string; input?: string; result?: string; status: string };
export type TextPart = { kind: "text"; text: string };
export type GoalPart = { kind: "goal"; status: string; text: string };
export type InjectPart = { kind: "inject"; text: string; at?: number };
export type Part = ToolPart | TextPart | GoalPart | InjectPart;
export type Msg = { role: "user"; text: string; at?: number } | { role: "assistant"; parts: Part[]; at?: number; result?: unknown };

export type ConvMeta = {
  id: string; title: string; updatedAt: number; running: boolean; cwd: string; model: string | null; effort: string | null;
  goal: { condition: string; iterations: number; last?: string } | null; qwen?: boolean; pinned: boolean; archived: boolean;
  queued: number; started: boolean; unread: boolean; status: string | null; startedAt: number | null; activity: string | null; tail: string;
};
export type TermMeta = { id: string; title?: string; alive?: boolean; [k: string]: unknown };
export type Note = { id: string; conv: string; title: string; kind: string; text: string; at: number; read: boolean };
export type Usage = { at: number; error: string | null; five?: { pct: number | null; resetsAt: string | null; rate: number | null }; week?: { pct: number | null; resetsAt: string | null; rate: number | null } };
