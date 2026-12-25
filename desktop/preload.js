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
  // "Jogando agora" (ver main.js): liga/desliga e avisa o jogo atual.
  activity: {
    setEnabled: (on) => ipcRenderer.send("activity-enable", Boolean(on)),
    onGame: (callback) => {
      const listener = (_event, name) => callback(name);
      ipcRenderer.on("activity-game", listener);
      return () => ipcRenderer.removeListener("activity-game", listener);
    },
  },
  // Nome e ícone da tela/janela escolhida no seletor (painel de transmissão).
  shareSource: {
    onPicked: (callback) => {
      const listener = (_event, data) => callback(data);
      ipcRenderer.on("share-source-picked", listener);
      return () => ipcRenderer.removeListener("share-source-picked", listener);
    },
    // "gpu" (placa de vídeo) ou "cpu" (processador), do liga/desliga do seletor.
    onEncoder: (callback) => {
      const listener = (_event, encoder) => callback(encoder === "cpu" ? "cpu" : "gpu");
      ipcRenderer.on("share-encoder-picked", listener);
      return () => ipcRenderer.removeListener("share-encoder-picked", listener);
    },
  },
  // Aviso de quem entrou numa call (janelinha no canto da tela).
  joinToast: {
    show: (data) => ipcRenderer.send("join-toast", data),
    onJoin: (callback) => {
      const listener = (_event, roomId) => callback(roomId);
      ipcRenderer.on("join-toast-join", listener);
      return () => ipcRenderer.removeListener("join-toast-join", listener);
    },
  },
  // Abrir com o Windows (aba Windows das configurações).
  autostart: {
    get: () => ipcRenderer.invoke("autostart-get"),
    set: (patch) => ipcRenderer.invoke("autostart-set", patch),
  },
  // "Copiar imagem" do chat (clipboard do sistema).
  clipboard: {
    writeImage: (dataUrl) => ipcRenderer.invoke("clipboard-write-image", dataUrl),
  },
  // Traz a janela pra frente (clique na notificação de menção).
  focusWindow: () => ipcRenderer.send("focus-main-window"),
  // Janelinha (picture in picture): arrastar/redimensionar seguindo o mouse
  // (ver "Janelinha" em main.js).
  pip: {
    moveStart: (mode) => ipcRenderer.send("pip-move-start", mode === "resize" ? "resize" : "move"),
    moveEnd: () => ipcRenderer.send("pip-move-end"),
  },
  // Overlay por cima do jogo (ver "Overlay" em main.js).
  overlay: {
    update: (state) => ipcRenderer.send("overlay-update", state),
  },
  // Atalhos globais de mutar/ensurdecer (ver "Atalhos globais" em main.js).
  shortcuts: {
    set: (map) => ipcRenderer.invoke("shortcuts-set", map),
    onTriggered: (callback) => {
      const listener = (_event, action) => callback(action);
      ipcRenderer.on("shortcut-triggered", listener);
      return () => ipcRenderer.removeListener("shortcut-triggered", listener);
    },
  },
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
