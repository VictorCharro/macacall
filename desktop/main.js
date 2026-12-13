const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  shell,
  nativeImage,
  ipcMain,
  desktopCapturer,
} = require("electron");
const path = require("path");
const fs = require("fs");
const { execFile, spawn } = require("child_process");
const { autoUpdater } = require("electron-updater");

const APP_URL = "https://macacall.vercel.app";
const ICON_PATH = path.join(__dirname, "icon.ico");

// Discord's own dark title bar colors -- matches the web app's palette.
const TITLE_BAR_COLOR = "#1e1f22";
const TITLE_BAR_SYMBOL_COLOR = "#f2f3f5";

let mainWindow = null;
let tray = null;
let isQuitting = false;

// Only one MacaCall window at a time -- a second launch just focuses the
// existing one instead of opening a duplicate.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    createWindow();
    createTray();

    // Let the site's own Notification.requestPermission() / push subscribe
    // flow through without an extra native prompt -- this *is* the trusted
    // shell for our own domain, there's nothing to gate here. Missing
    // "display-capture" here was the actual reason screen share did
    // nothing when clicked: this handler was rejecting the permission
    // before setDisplayMediaRequestHandler below ever got a chance to show
    // the picker, so getDisplayMedia() just failed silently.
    mainWindow.webContents.session.setPermissionRequestHandler(
      (_webContents, permission, callback) => {
        callback(
          permission === "notifications" ||
            permission === "media" ||
            permission === "display-capture" ||
            // Botão de tela cheia da transmissão (requestFullscreen) -- sem
            // isso o Electron negava e o botão não fazia nada.
            permission === "fullscreen",
        );
      },
    );
    // Chromium runs a synchronous "check" ahead of some permission requests
    // -- turns out "display-capture" IS one of them (contrary to what the
    // comment here used to claim): without it listed too, this handler
    // silently vetoed getDisplayMedia() before setDisplayMediaRequestHandler
    // below ever ran, so the share button did nothing at all -- no picker,
    // no error, nothing. That's on top of the setPermissionRequestHandler
    // fix from before, which alone wasn't enough.
    mainWindow.webContents.session.setPermissionCheckHandler(
      (_webContents, permission) =>
        permission === "notifications" ||
        permission === "media" ||
        permission === "display-capture" ||
        permission === "fullscreen",
    );

    // A regular Chrome browser shows its own screen/window picker for
    // getDisplayMedia() automatically; Electron doesn't, so without this
    // handler the call just hangs/rejects and screen share never starts.
    // Not using useSystemPicker here (tried previously) -- it only hands
    // off to the OS's own native picker on Windows 10 2004+/Windows 11 and
    // recent macOS, and silently shows nothing at all on anything older,
    // which looked identical to "the button does nothing" from the user's
    // side. desktopCapturer + our own picker window works the same way on
    // every supported OS/Electron combo instead of depending on that.
    mainWindow.webContents.session.setDisplayMediaRequestHandler(
      async (request, callback) => {
        const choice = await pickScreenSource({ withAudio: Boolean(request.audioRequested) });
        if (!choice) {
          callback({});
          return;
        }
        if (canCaptureAppAudio()) {
          // Áudio vem do nosso helper nativo (só os apps escolhidos, nunca o
          // próprio MacaCall), não do loopback do Electron -- o site pede
          // pelo window.macacallDesktop.systemAudio depois que a tela começa.
          callback({ video: choice.source });
          return;
        }
        callback({
          video: choice.source,
          // Sem o helper (não-Windows): loopback do sistema inteiro, só pra
          // tela cheia -- é o comportamento antigo.
          audio:
            request.audioRequested && choice.source.id.startsWith("screen:")
              ? "loopback"
              : undefined,
        });
      },
    );

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else mainWindow?.show();
    });

    setupAutoUpdater();
  });

  app.on("before-quit", () => {
    isQuitting = true;
    stopAppAudio();
  });

  app.on("window-all-closed", () => {
    // Minimizing to tray means "all windows closed" only really happens on
    // an explicit quit -- don't fall back to quitting on other platforms'
    // usual convention here, the tray is the whole point.
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#313338",
    icon: ICON_PATH,
    autoHideMenuBar: true,
    // Custom-colored title bar (Windows 11) with native minimize/maximize/
    // close buttons, matching Discord's own dark chrome. Electron ignores
    // titleBarOverlay gracefully where it isn't supported (Windows 10),
    // falling back to the default frame.
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: TITLE_BAR_COLOR,
      symbolColor: TITLE_BAR_SYMBOL_COLOR,
      height: 36,
    },
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });

  mainWindow.loadURL(APP_URL);

  // Discord's real client reserves an actual strip at the top of the window
  // for its title bar -- nothing else renders under it. Our page has no
  // such reserved space, so the native min/max/close overlay was drawing
  // straight on top of real app content (the members list, in the report
  // that caught this). Fixed the right way, not just "make the top
  // draggable": push the whole app down by the bar's height and paint a
  // real bar in its place, all injected from the shell side only -- the
  // site's own source is untouched, so browser users see none of this.
  const TITLE_BAR_HEIGHT = 36;
  const dragRegionCss = `
    :root { --electron-titlebar-h: ${TITLE_BAR_HEIGHT}px; }

    body::before {
      content: "";
      position: fixed;
      top: 0; left: 0; right: 0;
      height: var(--electron-titlebar-h);
      background: ${TITLE_BAR_COLOR};
      z-index: 2147483647;
      -webkit-app-region: drag;
    }

    /* The app shell at /bandos uses fixed inset-0 instead of normal
       document flow, so body padding alone wouldn't move it -- shift its
       top down explicitly. Everything else (landing, login, signup) is
       normal flow and just needs body's padding. */
    .fixed.inset-0 { top: var(--electron-titlebar-h) !important; }
    body { padding-top: var(--electron-titlebar-h); }
  `;
  mainWindow.webContents.on("did-finish-load", () => {
    mainWindow.webContents.insertCSS(dragRegionCss);
    mainWindow.webContents.executeJavaScript(updateButtonScript(TITLE_BAR_HEIGHT)).catch(() => {});
  });

  // Keep the app scoped to our own domain -- anything that would open a new
  // window (an external link, an OAuth popup, whatever) opens in the user's
  // real browser instead of spawning another Electron window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(APP_URL)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  // Closing the window minimizes to the tray instead of quitting -- same as
  // Discord. Only the tray's own "Sair" (or Cmd+Q) actually exits.
  mainWindow.on("close", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    mainWindow.hide();
  });
}

// Builds a small pill button next to the native minimize/maximize/close
// overlay (same reserved title-bar strip as the drag region above), hidden
// until an update is actually ready. Injected as a script rather than baked
// into the site's own source -- like the drag region, this only exists in
// the desktop shell, browser users never see it. Talks to main.js through
// window.macacallUpdater (preload.js), which is the only bridge exposed
// with contextIsolation on.
function updateButtonScript(titleBarHeight) {
  return `(() => {
    if (document.getElementById("macacall-update-btn")) return;
    const btn = document.createElement("button");
    btn.id = "macacall-update-btn";
    btn.type = "button";
    btn.style.cssText = \`
      position: fixed; top: ${(titleBarHeight - 28) / 2}px; right: 150px;
      z-index: 2147483647; display: none; align-items: center; gap: 6px;
      height: 28px; padding: 0 12px; border: none; border-radius: 14px;
      background: #5865f2; color: #fff; font: 700 12px "Segoe UI", Inter, Arial, sans-serif;
      cursor: pointer; -webkit-app-region: no-drag; box-shadow: 0 2px 6px rgba(0,0,0,.35);
    \`;
    document.body.appendChild(btn);

    btn.addEventListener("click", () => {
      if (btn.dataset.state !== "ready") return;
      btn.disabled = true;
      btn.textContent = "Reiniciando...";
      window.macacallUpdater.triggerUpdate();
    });

    window.macacallUpdater.onStatus((data) => {
      btn.dataset.state = data.state;
      if (data.state === "downloading") {
        btn.style.display = "inline-flex";
        btn.disabled = true;
        btn.textContent = "Baixando atualização...";
      } else if (data.state === "ready") {
        btn.style.display = "inline-flex";
        btn.disabled = false;
        btn.textContent = "🐒 Atualizar agora";
      } else {
        btn.style.display = "none";
      }
    });
  })();`;
}

// Janelas auxiliares (seletor de tela, diálogos) abrem centralizadas sobre a
// janela do MacaCall -- sem isso o Windows põe no monitor principal, que com
// 2 monitores pode ser o outro.
function centeredOnMain(width, height) {
  if (!mainWindow || mainWindow.isDestroyed()) return {};
  const b = mainWindow.getBounds();
  return {
    x: Math.round(b.x + (b.width - width) / 2),
    y: Math.round(b.y + (b.height - height) / 2),
  };
}

// Lists available screens/windows (and, on Windows with the helper, the apps
// currently playing sound) and shows a small themed picker (picker.html +
// picker-preload.js). Resolves to { source } or null if cancelled/closed.
// The app checkboxes are remembered (audio-prefs.json) and used by
// startAppAudio() when the site asks for the share's audio.
async function pickScreenSource({ withAudio }) {
  const [rawSources, apps] = await Promise.all([
    desktopCapturer.getSources({
      types: ["screen", "window"],
      thumbnailSize: { width: 480, height: 270 },
      fetchWindowIcons: true,
    }),
    withAudio && canCaptureAppAudio() ? listAudioApps() : Promise.resolve(null),
  ]);
  const sources = rawSources.map((s) => ({
    id: s.id,
    name: s.name,
    kind: s.id.startsWith("screen:") ? "screen" : "window",
    thumbnail: s.thumbnail.toDataURL(),
    icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
  }));
  const muted = new Set(loadAudioPrefs().mutedExes);
  const audioApps = apps
    ? apps.map((a) => ({ key: a.key, name: a.name, checked: !muted.has(a.key) }))
    : null;

  return new Promise((resolve) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const PICKER_W = 860;
    const PICKER_H = 680;
    const picker = new BrowserWindow({
      width: PICKER_W,
      height: PICKER_H,
      ...centeredOnMain(PICKER_W, PICKER_H),
      parent: mainWindow ?? undefined,
      modal: !!mainWindow,
      resizable: false,
      minimizable: false,
      maximizable: false,
      frame: false,
      backgroundColor: TITLE_BAR_COLOR,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "picker-preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    picker.setMenuBarVisibility(false);
    picker.loadFile(path.join(__dirname, "picker.html"));

    picker.once("ready-to-show", () => {
      picker.webContents.send("picker-sources", { sources, audioApps });
      picker.show();
    });

    function onResponse(event, response) {
      if (event.sender !== picker.webContents) return;
      ipcMain.removeListener("picker-response", onResponse);
      const source = response?.sourceId
        ? rawSources.find((s) => s.id === response.sourceId) ?? null
        : null;
      if (source && audioApps && Array.isArray(response.mutedExes)) {
        // Guarda o que foi desmarcado (inclusive apps que não estão abertos
        // agora continuam desmarcados da última vez).
        const visible = new Set(audioApps.map((a) => a.key));
        const keep = [...muted].filter((k) => !visible.has(k));
        saveAudioPrefs({ mutedExes: [...keep, ...response.mutedExes.map(String)] });
      }
      settle(source ? { source } : null);
      picker.close();
    }
    ipcMain.on("picker-response", onResponse);

    picker.on("closed", () => {
      ipcMain.removeListener("picker-response", onResponse);
      settle(null);
    });
  });
}

// ---------------------------------------------------------------------------
// Áudio da transmissão só dos apps escolhidos (Windows).
//
// O helper nativo (native/macacall-audiocap.exe, fonte em native/audiocap.cpp)
// usa o "process loopback" do Windows: captura o som de um processo (e
// filhos) ou de tudo menos um processo. O Electron/Chromium não expõem isso
// -- o "loopback" deles pega a mistura inteira do PC, inclusive a voz da
// call, que volta como eco pra quem assiste.
//
// Dois modos:
//  - nada desmarcado no seletor: UM helper "exclude <pid do MacaCall>" =
//    todo o som do PC menos o próprio MacaCall (a call nunca vaza).
//  - algum app desmarcado: o Windows só aceita UM processo por captura, então
//    "tudo menos MacaCall e Discord" não dá pra pedir. Aí roda um helper
//    "include <pid>" pra cada processo marcado que está tocando som, e o site
//    mistura. Reescaneia a cada 4s pra pegar app que começou a tocar depois.
// O PCM (s16le, 48 kHz, estéreo) vai pro site por IPC; o site transforma em
// MediaStreamTrack (src/lib/desktopAudio.ts) e publica como áudio da tela.
// ---------------------------------------------------------------------------

function audiocapPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "native", "macacall-audiocap.exe")
    : path.join(__dirname, "native", "macacall-audiocap.exe");
}

function canCaptureAppAudio() {
  return process.platform === "win32" && fs.existsSync(audiocapPath());
}

const AUDIO_PREFS_PATH = () => path.join(app.getPath("userData"), "audio-prefs.json");

function loadAudioPrefs() {
  try {
    const raw = JSON.parse(fs.readFileSync(AUDIO_PREFS_PATH(), "utf8"));
    return { mutedExes: Array.isArray(raw.mutedExes) ? raw.mutedExes.map(String) : [] };
  } catch {
    return { mutedExes: [] };
  }
}

function saveAudioPrefs(prefs) {
  try {
    fs.writeFileSync(AUDIO_PREFS_PATH(), JSON.stringify(prefs));
  } catch {
    // sem onde salvar: só não lembra da escolha
  }
}

function ownPids() {
  return new Set([process.pid, ...app.getAppMetrics().map((m) => m.pid)]);
}

// Processos com sessão de áudio, agrupados por executável (o Chrome, por
// exemplo, toca som de um processo filho -- todos viram "Google Chrome").
// O próprio MacaCall nunca aparece: ele está sempre fora da transmissão.
function listAudioApps() {
  return new Promise((resolve) => {
    execFile(audiocapPath(), ["--list"], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      if (err) return resolve([]);
      let rows = [];
      try {
        rows = JSON.parse(stdout);
      } catch {
        return resolve([]);
      }
      const mine = ownPids();
      const ownExe = path.basename(process.execPath).toLowerCase();
      const byExe = new Map();
      for (const row of rows) {
        const key = String(row.exe || "").toLowerCase();
        if (!key || mine.has(row.pid) || key === ownExe) continue;
        const entry = byExe.get(key) ?? { key, name: row.name || row.exe, pids: [] };
        entry.pids.push(row.pid);
        byExe.set(key, entry);
      }
      resolve([...byExe.values()].sort((a, b) => a.name.localeCompare(b.name)));
    });
  });
}

let audioSession = null;

function stopAppAudio() {
  if (!audioSession) return;
  clearInterval(audioSession.rescan);
  for (const child of audioSession.children.values()) {
    try {
      child.stdin.end();
      child.kill();
    } catch {
      // já saiu
    }
  }
  audioSession = null;
}

function spawnCapture(session, mode, pid) {
  const id = `${mode}-${pid}`;
  if (session.children.has(id)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const child = spawn(audiocapPath(), ["--capture", mode, String(pid)], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    session.children.set(id, child);
    let ready = false;
    const timer = setTimeout(() => resolve(false), 5000);
    child.stderr.on("data", (d) => {
      if (!ready && d.toString().includes("READY")) {
        ready = true;
        clearTimeout(timer);
        resolve(true);
      }
    });
    child.stdout.on("data", (chunk) => {
      if (audioSession !== session || !session.sender || session.sender.isDestroyed()) return;
      session.sender.send("sysaudio-data", id, chunk);
    });
    child.on("exit", () => {
      clearTimeout(timer);
      session.children.delete(id);
      if (!ready) resolve(false);
      if (audioSession === session && session.sender && !session.sender.isDestroyed()) {
        session.sender.send("sysaudio-stream-ended", id);
      }
    });
    child.on("error", () => {
      clearTimeout(timer);
      session.children.delete(id);
      resolve(false);
    });
  });
}

async function startAppAudio(sender) {
  stopAppAudio();
  if (!canCaptureAppAudio()) return false;
  const session = { sender, children: new Map(), rescan: null };
  audioSession = session;
  const muted = new Set(loadAudioPrefs().mutedExes);

  if (muted.size === 0) {
    // Tudo menos o MacaCall (e os processos filhos dele, onde o Chromium
    // toca o áudio de verdade).
    return spawnCapture(session, "exclude", process.pid);
  }

  const includeAll = async () => {
    const apps = await listAudioApps();
    if (audioSession !== session) return;
    await Promise.all(
      apps
        .filter((a) => !muted.has(a.key))
        .flatMap((a) => a.pids.map((pid) => spawnCapture(session, "include", pid))),
    );
  };
  await includeAll();
  session.rescan = setInterval(() => void includeAll(), 4000);
  return true;
}

ipcMain.handle("sysaudio-start", (event) => startAppAudio(event.sender));
ipcMain.on("sysaudio-stop", () => stopAppAudio());

// Native dialog.showMessageBox is the plain OS-styled box -- looks nothing
// like the app. This is our own small themed window instead (dialog.html +
// dialog-preload.js), resolving to the index of whichever button was
// clicked (or -1 if the window was closed without choosing).
function showCustomDialog({ title, message, icon, buttons = ["OK"], defaultIndex = 0 }) {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const dlg = new BrowserWindow({
      width: 380,
      height: 190,
      ...centeredOnMain(380, 190),
      parent: mainWindow ?? undefined,
      modal: !!mainWindow,
      resizable: false,
      minimizable: false,
      maximizable: false,
      frame: false,
      backgroundColor: TITLE_BAR_COLOR,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "dialog-preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    dlg.setMenuBarVisibility(false);
    dlg.loadFile(path.join(__dirname, "dialog.html"));

    dlg.once("ready-to-show", () => {
      dlg.webContents.send("dialog-init", { title, message, icon, buttons, defaultIndex });
      dlg.show();
    });

    function onResponse(event, index) {
      if (event.sender !== dlg.webContents) return;
      ipcMain.removeListener("dialog-response", onResponse);
      settle(index);
      dlg.close();
    }
    ipcMain.on("dialog-response", onResponse);

    dlg.on("closed", () => {
      ipcMain.removeListener("dialog-response", onResponse);
      settle(-1);
    });
  });
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(ICON_PATH));
  tray.setToolTip("MacaCall");

  const contextMenu = Menu.buildFromTemplate([
    {
      label: "Abrir MacaCall",
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
      },
    },
    {
      label: "Iniciar com o Windows",
      type: "checkbox",
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked });
      },
    },
    { type: "separator" },
    {
      label: "Verificar atualizações",
      click: () => checkForUpdates({ manual: true }),
    },
    { type: "separator" },
    {
      label: "Sair",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on("click", () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}

// Checks GitHub Releases (via the `publish` config in package.json) for a
// newer tagged version, downloads it in the background, and prompts to
// restart once it's ready -- no manual .exe download needed for updates
// after this first release. `manual` controls whether "you're already up
// to date" / errors get a dialog (tray menu click) or stay silent
// (the automatic startup check, which shouldn't nag on every launch).
let manualCheckInFlight = false;

function sendUpdateStatus(data) {
  mainWindow?.webContents.send("update-status", data);
}

// Clicking the injected title-bar button (updateButtonScript above) is the
// one-click "just update it" flow the modal dialog never really was --
// quitAndInstall(true, true) below is the same silent/no-wizard install the
// dialog used to trigger, just without making the user read a popup first.
ipcMain.on("trigger-update", () => {
  isQuitting = true;
  autoUpdater.quitAndInstall(true, true);
});

function setupAutoUpdater() {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on("update-available", (info) => {
    sendUpdateStatus({ state: "downloading", version: info.version });
  });

  autoUpdater.on("update-downloaded", (info) => {
    // No more interrupting modal here -- the title-bar button (next to
    // minimize) lights up instead, and updating is just one click on it
    // whenever the user's ready, same as Chrome/Discord's own "relaunch to
    // update" pill.
    sendUpdateStatus({ state: "ready", version: info.version });
  });

  autoUpdater.on("error", (err) => {
    if (manualCheckInFlight) {
      showCustomDialog({
        icon: "⚠️",
        title: "Erro ao buscar atualização",
        message: err?.message ?? String(err),
      });
    }
    manualCheckInFlight = false;
  });

  autoUpdater.on("update-not-available", () => {
    if (manualCheckInFlight) {
      showCustomDialog({
        icon: "🐵",
        title: "MacaCall",
        message: "Você já está na versão mais recente.",
      });
    }
    manualCheckInFlight = false;
  });

  // Silent check on startup -- only surfaces UI once an update actually
  // finishes downloading (the dialog above).
  checkForUpdates({ manual: false });
}

function checkForUpdates({ manual }) {
  manualCheckInFlight = manual;
  // Errors surface through the "error" event below (electron-updater fires
  // both that and a rejected promise for the same failure) -- catching here
  // too would just double the dialog.
  autoUpdater.checkForUpdates().catch(() => {});
}
