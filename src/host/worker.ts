import type { HostReply, HostRequest } from "../shared/transport.js";
import { HostService } from "./service.js";

type HostPort = {
  postMessage(message: HostReply): void;
  on(event: "message", receive: (event: { data: HostRequest }) => void): void;
};

const root = process.argv[2];
const electronPort = (process as NodeJS.Process & { parentPort?: HostPort }).parentPort;
const nodePort: HostPort | undefined = process.send ? {
  postMessage: (message) => { process.send?.(message); },
  on: (_event, receive) => process.on("message", (data: HostRequest) => receive({ data })),
} : undefined;
const port = electronPort ?? nodePort;
if (!root || !port) throw new Error("Necromancer host requires a data directory and an IPC parent.");

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

try {
  const host = new HostService(root);
  let shuttingDown = false;
  const emit = (message: HostReply) => port.postMessage(message);
  host.subscribe((event) => emit({ type: "event", event }));
  const ready = host.initialize();
  let stopping: Promise<void> | undefined;

  function shutdown(): Promise<void> {
    shuttingDown = true;
    stopping ??= ready.catch(() => undefined).then(() => host.shutdown());
    return stopping;
  }

  async function handle(request: HostRequest): Promise<void> {
    try {
      if (request.type === "shutdown") {
        await shutdown();
        emit({ type: "response", id: request.id });
        setImmediate(() => process.exit(0));
        return;
      }
      await ready;
      if (shuttingDown) throw new Error("工作台正在停止。");
      const result = request.type === "snapshot" ? host.snapshot()
        : request.type === "events" ? host.events(request.after)
          : await host.command(request.command);
      emit({ type: "response", id: request.id, result });
    } catch (error) {
      emit({ type: "response", id: request.id, error: errorMessage(error) });
    }
  }
  port.on("message", ({ data }) => { void handle(data); });
  void ready.then(
    () => { if (!shuttingDown) emit({ type: "ready" }); },
    (error) => { if (!shuttingDown) emit({ type: "error", error: errorMessage(error) }); },
  );
  const stopOnExit = () => { void shutdown().then(() => process.exit(0), () => process.exit(1)); };
  process.once("disconnect", stopOnExit);
  process.once("SIGTERM", stopOnExit);
} catch (error) {
  port.postMessage({ type: "error", error: errorMessage(error) });
  process.exitCode = 1;
}
