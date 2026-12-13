const { contextBridge, ipcRenderer } = require("electron");

// contextIsolation is on and nodeIntegration is off in main.js, so this is
// the only door between the page and Electron.
contextBridge.exposeInMainWorld("macacallUpdater", {
  onStatus: (callback) =>
    ipcRenderer.on("update-status", (_event, data) => callback(data)),
  triggerUpdate: () => ipcRenderer.send("trigger-update"),
});

// Áudio da transmissão só dos apps escolhidos (ver "Áudio da transmissão" em
// main.js). O site (src/lib/desktopAudio.ts) usa isso quando existe; no
// navegador normal window.macacallDesktop nem existe.
contextBridge.exposeInMainWorld("macacallDesktop", {
  systemAudio: {
    available: process.platform === "win32",
    start: () => ipcRenderer.invoke("sysaudio-start"),
    stop: () => ipcRenderer.send("sysaudio-stop"),
    onData: (callback) => {
      const listener = (_event, id, chunk) => callback(id, chunk);
      ipcRenderer.on("sysaudio-data", listener);
      return () => ipcRenderer.removeListener("sysaudio-data", listener);
    },
    onStreamEnded: (callback) => {
      const listener = (_event, id) => callback(id);
      ipcRenderer.on("sysaudio-stream-ended", listener);
      return () => ipcRenderer.removeListener("sysaudio-stream-ended", listener);
    },
  },
});
