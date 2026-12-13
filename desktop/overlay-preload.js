const { contextBridge, ipcRenderer } = require("electron");

// Overlay (overlay.html): só recebe o estado da call, não manda nada.
contextBridge.exposeInMainWorld("overlayAPI", {
  onState: (callback) => ipcRenderer.on("overlay-state", (_event, data) => callback(data)),
});
