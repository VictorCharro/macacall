const { contextBridge, ipcRenderer } = require("electron");

// Same locked-down pattern as the other preload scripts: this page gets
// exactly the calls it needs, nothing else from Node/Electron.
contextBridge.exposeInMainWorld("pickerAPI", {
  onSources: (callback) => ipcRenderer.on("picker-sources", (_event, data) => callback(data)),
  choose: (sourceId, mutedExes) => ipcRenderer.send("picker-response", { sourceId, mutedExes }),
  cancel: () => ipcRenderer.send("picker-response", null),
});
