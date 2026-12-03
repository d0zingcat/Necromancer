import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, shell, Tray, utilityProcess, type UtilityProcess } from "electron";
import { mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HostCommand } from "../shared/contracts.js";
import { ipc } from "../shared/contracts.js";
import type { HostReply, HostRequest } from "../shared/transport.js";

const appDirectory = fileURLToPath(new URL("../", import.meta.url));
const dataRoot = process.env.NECROMANCER_DATA_DIR;
if (dataRoot && isAbsolute(dataRoot)) {
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  app.setPath("userData", dataRoot);
}
type Outgoing = HostRequest extends infer R ? R extends HostRequest ? Omit<R, "id"> : never : never;
type Waiting = { resolve: (value: unknown) => void; reject: (error: Error) => void };

class HostClient {
  private child?: UtilityProcess;
  private next = 1;
  private readonly pending = new Map<number, Waiting>();
  private closing = false;
  private restartTimer?: ReturnType<typeof setTimeout>;
  private restartAttempts = 0;

  start(): void {
    if (this.child || this.closing) return;
    clearTimeout(this.restartTimer);
    this.restartTimer = undefined;
    const child = utilityProcess.fork(join(appDirectory, "host", "worker.js"), [app.getPath("userData")], {
      serviceName: "Necromancer Host",
      stdio: "inherit",
    });
    this.child = child;
    let readyAt = 0;
    child.on("message", (message: HostReply) => {
      switch (message.type) {
        case "ready":
          readyAt = Date.now();
          break;
        case "event":
          if (window && !window.isDestroyed()) window.webContents.send(ipc.event, message.event);
          break;
        case "response": {
          const request = this.pending.get(message.id);
          this.pending.delete(message.id);
          if (message.error) request?.reject(new Error(message.error));
          else request?.resolve(message.result);
          break;
        }
        case "error":
          this.fail(message.error);
          if (this.child === child) {
            this.child = undefined;
            child.kill();
          }
          break;
      }
    });
    child.on("exit", (code) => {
      if (this.child !== child) return;
      this.child = undefined;
      this.fail(`Necromancer 宿主已退出（${code}）。请重试。`);
      if (readyAt && Date.now() - readyAt >= 60_000) this.restartAttempts = 0;
      if (readyAt && !this.closing && this.restartAttempts < 3) {
        const delay = 500 * 2 ** this.restartAttempts++;
        this.restartTimer = setTimeout(() => this.start(), delay);
      }
    });
  }

  request(payload: Outgoing): Promise<unknown> {
    if (!this.child && this.closing) return Promise.resolve();
    this.start();
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.child?.postMessage({ ...payload, id });
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    clearTimeout(this.restartTimer);
    if (!this.child) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.request({ type: "shutdown" }),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, 5_000); }),
      ]);
    } catch {
      // The host can exit while Electron is shutting down.
    } finally {
      clearTimeout(timer);
      this.child?.kill();
      this.child = undefined;
      this.fail("Necromancer 已退出。");
    }
  }

  private fail(reason: string): void {
    for (const waiter of this.pending.values()) waiter.reject(new Error(reason));
    this.pending.clear();
  }
}

const host = new HostClient();
let window: BrowserWindow | undefined;
let tray: Tray | undefined;
let quitting = false;

function windowBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? "#000000" : "#ffffff";
}

function createWindow(): void {
  if (window) {
    window.show();
    window.focus();
    return;
  }
  window = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 680,
    show: false,
    title: "Necromancer",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    backgroundColor: windowBackgroundColor(),
    webPreferences: {
      preload: join(appDirectory, "main", "preload.cjs"),
      contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.once("ready-to-show", () => window?.show());
  window.on("closed", () => { window = undefined; });
  void window.loadFile(join(appDirectory, "renderer", "index.html")).catch((error: Error) => {
    dialog.showErrorBox("Necromancer 启动失败", error.message);
  });
}

function trayImage(): Electron.NativeImage {
  const side = 36;
  const pixels = Buffer.alloc(side * side * 4);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const dx = Math.abs(x - 17.5);
      const dy = Math.abs(y - 17.5);
      if ((dx + dy >= 10 && dx + dy <= 14) || dx + dy <= 4) {
        pixels[(y * side + x) * 4 + 3] = 255;
      }
    }
  }
  const icon = nativeImage.createFromBitmap(pixels, { width: side, height: side, scaleFactor: 2 });
  icon.setTemplateImage(true);
  return icon;
}

function trusted(event: Electron.IpcMainInvokeEvent): void {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
    throw new Error("无权访问本机宿主。");
  }
}

function registerIpc(): void {
  ipcMain.handle(ipc.snapshot, (event) => { trusted(event); return host.request({ type: "snapshot" }); });
  ipcMain.handle(ipc.command, (event, command: HostCommand) => { trusted(event); return host.request({ type: "command", command }); });
  ipcMain.handle(ipc.events, (event, after: number) => { trusted(event); return host.request({ type: "events", after }); });
  ipcMain.handle(ipc.chooseRepository, async (event) => {
    trusted(event);
    const result = await dialog.showOpenDialog(window!, { title: "选择本地 Git 仓库", properties: ["openDirectory"] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle(ipc.openExternal, async (event, value: string) => {
    trusted(event);
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password
        || !/^(?:[a-z0-9-]+\.)*(?:feishu\.cn|larksuite\.com)$/i.test(url.hostname)) {
      throw new Error("仅可打开受支持的飞书来源链接。");
    }
    await shell.openExternal(url.href);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => { if (app.isReady()) createWindow(); });
  app.on("activate", () => { if (app.isReady()) createWindow(); });
  app.on("window-all-closed", () => { /* Keep the local host running in the menu bar. */ });
  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    void host.close().finally(() => app.quit());
  });

  void app.whenReady().then(() => {
    registerIpc();
    host.start();
    createWindow();
    nativeTheme.on("updated", () => window?.setBackgroundColor(windowBackgroundColor()));
    tray = new Tray(trayImage());
    tray.setToolTip("Necromancer");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "打开 Necromancer", click: createWindow },
      { type: "separator" },
      { label: "退出 Necromancer", role: "quit" },
    ]));
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
    ]));
  }).catch((error: Error) => {
    dialog.showErrorBox("Necromancer 启动失败", error.message);
    app.quit();
  });
}
