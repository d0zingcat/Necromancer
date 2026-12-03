import type { DesktopApi, HostEvent } from "../shared/contracts.js" with { "resolution-mode": "import" };
import { contextBridge, ipcRenderer } from "electron";

// A sandboxed preload can require Electron but cannot load application modules.
const api: DesktopApi = {
  snapshot: () => ipcRenderer.invoke("necromancer:snapshot"),
  command: (command) => ipcRenderer.invoke("necromancer:command", command),
  events: (after) => ipcRenderer.invoke("necromancer:events", after),
  onEvent: (callback) => {
    const receive = (_event: Electron.IpcRendererEvent, event: HostEvent) => callback(event);
    ipcRenderer.on("necromancer:event", receive);
    return () => ipcRenderer.removeListener("necromancer:event", receive);
  },
  chooseRepository: () => ipcRenderer.invoke("necromancer:choose-repository"),
  openExternal: (url) => ipcRenderer.invoke("necromancer:open-external", url),
};
contextBridge.exposeInMainWorld("necromancer", api);
