const { contextBridge, ipcRenderer } = require("electron");

// Janela de atualização (update.html): recebe o estado e devolve a ação
// escolhida. Nada mais do Node/Electron fica exposto.
contextBridge.exposeInMainWorld("updateAPI", {
  onState: (callback) => ipcRenderer.on("update-window-state", (_event, data) => callback(data)),
  action: (name) => ipcRenderer.send("update-window-action", name),
});
