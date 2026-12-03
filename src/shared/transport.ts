import type { HostCommand, HostEvent } from "./contracts.js";

export type HostRequest =
  | { id: number; type: "snapshot" }
  | { id: number; type: "shutdown" }
  | { id: number; type: "command"; command: HostCommand }
  | { id: number; type: "events"; after: number };

export type HostReply =
  | { type: "ready" }
  | { type: "event"; event: HostEvent }
  | { type: "response"; id: number; result?: unknown; error?: string }
  | { type: "error"; error: string };
