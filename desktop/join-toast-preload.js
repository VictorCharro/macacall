const { contextBridge, ipcRenderer } = require("electron");

// Aviso de quem entrou (join-toast.html): recebe o aviso e devolve o clique.
contextBridge.exposeInMainWorld("joinToastAPI", {
  onShow: (callback) => ipcRenderer.on("join-toast-show", (_event, data) => callback(data)),
  hover: (on) => ipcRenderer.send("join-toast-hover", Boolean(on)),
  action: (kind) => ipcRenderer.send("join-toast-action", String(kind)),
});
