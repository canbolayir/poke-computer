const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("pokeGate", {
  getStatus: () => ipcRenderer.invoke("status:get"),
  updateSettings: (patch) => ipcRenderer.invoke("settings:update", patch),
  startGate: (payload) => ipcRenderer.invoke("gate:start", payload),
  stopGate: () => ipcRenderer.invoke("gate:stop"),
  installDependency: (name) => ipcRenderer.invoke("dependency:install", name),
  openExternal: (url) => ipcRenderer.invoke("external:open", url),
  writeClipboard: (text) => ipcRenderer.invoke("clipboard:write", text),
  minimizeWindow: () => ipcRenderer.invoke("window:minimize"),
  closeWindow: () => ipcRenderer.invoke("window:close"),
  onLogs: (callback) => {
    const handler = (_event, logs) => callback(logs);
    ipcRenderer.on("logs:update", handler);
    return () => ipcRenderer.removeListener("logs:update", handler);
  },
  onToolActivity: (callback) => {
    const handler = (_event, activity) => callback(activity);
    ipcRenderer.on("tools:update", handler);
    return () => ipcRenderer.removeListener("tools:update", handler);
  },
  onGate: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on("gate:update", handler);
    return () => ipcRenderer.removeListener("gate:update", handler);
  },
});
