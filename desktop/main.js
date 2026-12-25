const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  shell,
  nativeImage,
  clipboard,
  ipcMain,
  desktopCapturer,
  globalShortcut,
  screen,
} = require("electron");
const path = require("path");
const fs = require("fs");
const { execFile, spawn } = require("child_process");
const { autoUpdater } = require("electron-updater");

// H264 pela placa de vídeo na transmissão de tela. O LiveKit negocia H264
// "constrained baseline" (profile-level-id 42e01f) e, no Windows, o Chromium
// só oferece o encoder de hardware (Media Foundation: AMF na AMD, QSV na
// Intel) pra esse perfil com a feature PlatformH264CbpEncoding ligada --
// desligada por padrão só no Windows. Sem ela o WebRTC cai no OpenH264
// (processador): 1080p a ~14 fps. O 1.1.12 tentou "MediaFoundationH264CbpEncoding",
// nome antigo que o Chromium 150 (Electron 43) não conhece mais, por isso
// nada mudou. Camadas abaixo de 360p continuam no OpenH264 (regra do Chromium,
// qualidade melhor em baixa resolução) e placas NVIDIA o Chromium pula nesse
// perfil (crbug.com/1088650): pra elas o site pede H264 High (src/lib/gpuCodec.ts),
// perfil em que a NVIDIA não é pulada.
app.commandLine.appendSwitch("enable-features", "PlatformH264CbpEncoding");

// Usar a placa de vídeo sempre que der, sem opção pra ninguém configurar:
//  - ignore-gpu-blocklist: o Chromium desliga a aceleração (vídeo e desenho
//    da tela) em placas/drivers da lista dele, e aí tudo roda no processador.
//    Se a placa travar mesmo, o próprio Chromium volta pro processador sozinho
//    depois de algumas quedas do processo da GPU.
//  - force_high_performance_gpu: notebook com duas placas usa a dedicada
//    (NVIDIA/AMD) em vez da integrada, igual jogo.
app.commandLine.appendSwitch("ignore-gpu-blocklist");
app.commandLine.appendSwitch("force_high_performance_gpu");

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
    // Sem isso as notificações do Windows (menção no chat) não aparecem.
    if (process.platform === "win32") app.setAppUserModelId("com.macacall.desktop");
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
            permission === "fullscreen" ||
            // "Copiar imagem" do chat (navigator.clipboard.write).
            permission === "clipboard-sanitized-write",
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
        permission === "fullscreen" ||
        permission === "clipboard-sanitized-write",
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
        // Placa de vídeo ou processador (liga/desliga do seletor): o site usa
        // isso pra escolher o codec da transmissão (src/lib/screenShare.ts).
        mainWindow?.webContents.send("share-encoder-picked", choice.encoder);
        // Nome/ícone do que foi escolhido, pro painel de transmissão do site.
        try {
          const icon = choice.source.appIcon && !choice.source.appIcon.isEmpty()
            ? choice.source.appIcon.resize({ width: 32, height: 32 }).toDataURL()
            : null;
          mainWindow?.webContents.send("share-source-picked", {
            name: ptSourceName(choice.source.name),
            icon,
            kind: choice.source.id.startsWith("screen:") ? "screen" : "window",
          });
        } catch {
          // sem nome: o site mostra "Tela 1"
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
  // Aberto pelo Windows no login: fica só na bandeja (se assim configurado).
  const startHidden = process.argv.includes("--autostart") && loadAppPrefs().startMinimized;
  mainWindow = new BrowserWindow({
    show: !startHidden,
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
  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    // A janelinha (picture in picture) do próprio site: ver "Janelinha" abaixo.
    if (frameName === PIP_FRAME && (url === "about:blank" || url === "")) {
      return { action: "allow", overrideBrowserWindowOptions: pipWindowOptions() };
    }
    shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("did-create-window", (child, details) => {
    if (details.frameName === PIP_FRAME) setupPipWindow(child);
    else child.destroy();
  });
  // Recarregou/caiu: a janelinha ficaria vazia por cima de tudo.
  mainWindow.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) closePipWindow();
  });
  mainWindow.webContents.on("render-process-gone", () => closePipWindow());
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

  // Overlay aparece quando você sai da janela do MacaCall (foi pro jogo).
  mainWindow.on("focus", refreshOverlay);
  mainWindow.on("blur", refreshOverlay);
  mainWindow.on("hide", refreshOverlay);
  mainWindow.on("minimize", refreshOverlay);
}

// ---------------------------------------------------------------------------
// Janelinha (picture in picture, pedido do dono 19/12). O site abre com
// window.open("about:blank", "macacall-pip") e desenha nela direto (mesma
// origem, mesmo processo: createPortal do React), então o vídeo não é
// copiado nem recodificado. Aqui ela vira: sem moldura, sempre no topo no
// mesmo nível do overlay (fica por cima de jogo em janela/sem borda; tela
// cheia EXCLUSIVA esconde qualquer janela), sem roubar o foco do jogo ao
// clicar (focusable: false), 16:9. Arrastar e redimensionar: o site manda
// pip-move-start/end e a gente segue o mouse (janela sem foco não tem barra
// de título pra arrastar). Lembra tamanho e lugar em pip-bounds.json.
// ---------------------------------------------------------------------------
const PIP_FRAME = "macacall-pip";
const PIP_MIN_W = 240;
const PIP_MAX_W = 1600;
const PIP_RATIO = 16 / 9;
const PIP_BOUNDS_PATH = () => path.join(app.getPath("userData"), "pip-bounds.json");
let pipWin = null;
let pipMove = null;
let pipTopTimer = null;
let pipSaveTimer = null;

function pipDefaultBounds() {
  const display =
    mainWindow && !mainWindow.isDestroyed()
      ? screen.getDisplayMatching(mainWindow.getBounds())
      : screen.getPrimaryDisplay();
  const area = display.workArea;
  const width = 480;
  const height = Math.round(width / PIP_RATIO);
  return {
    x: Math.round(area.x + area.width - width - 24),
    y: Math.round(area.y + area.height - height - 24),
    width,
    height,
  };
}

function pipSavedBounds() {
  try {
    const b = JSON.parse(fs.readFileSync(PIP_BOUNDS_PATH(), "utf8"));
    const width = Math.min(PIP_MAX_W, Math.max(PIP_MIN_W, Math.round(Number(b.width))));
    const height = Math.round(width / PIP_RATIO);
    const x = Math.round(Number(b.x));
    const y = Math.round(Number(b.y));
    if (![width, x, y].every(Number.isFinite)) return null;
    // Monitor que sumiu: só vale se ainda tiver um pedaço bom dentro da tela.
    const visible = screen.getAllDisplays().some(({ workArea: a }) => {
      const w = Math.min(x + width, a.x + a.width) - Math.max(x, a.x);
      const h = Math.min(y + height, a.y + a.height) - Math.max(y, a.y);
      return w >= 100 && h >= 60;
    });
    return visible ? { x, y, width, height } : null;
  } catch {
    return null;
  }
}

function pipWindowOptions() {
  return {
    ...(pipSavedBounds() ?? pipDefaultBounds()),
    minWidth: PIP_MIN_W,
    minHeight: Math.round(PIP_MIN_W / PIP_RATIO),
    frame: false,
    resizable: true,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    hasShadow: true,
    backgroundColor: "#000000",
    title: "MacaCall",
    icon: ICON_PATH,
    autoHideMenuBar: true,
  };
}

function setupPipWindow(child) {
  if (pipWin && pipWin !== child && !pipWin.isDestroyed()) pipWin.destroy();
  pipWin = child;
  // Fechar/esconder a janela principal (bandeja) não leva a janelinha junto.
  if (child.getParentWindow()) child.setParentWindow(null);
  child.setAlwaysOnTop(true, "screen-saver");
  child.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  child.setAspectRatio(PIP_RATIO);
  child.setMenuBarVisibility(false);
  child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  child.webContents.on("will-navigate", (event) => event.preventDefault());
  const save = () => {
    if (pipSaveTimer) clearTimeout(pipSaveTimer);
    pipSaveTimer = setTimeout(() => {
      if (!pipWin || pipWin.isDestroyed()) return;
      try {
        fs.writeFileSync(PIP_BOUNDS_PATH(), JSON.stringify(pipWin.getBounds()));
      } catch {
        // sem onde salvar
      }
    }, 400);
  };
  child.on("moved", save);
  child.on("resized", save);
  child.on("closed", () => {
    if (pipWin === child) pipWin = null;
    stopPipMove(false);
    if (pipTopTimer) clearInterval(pipTopTimer);
    pipTopTimer = null;
  });
  // Jogo sem borda também fica "sempre no topo": reafirma de tempos em tempos
  // (igual ao overlay) pra janelinha não sumir atrás dele.
  if (pipTopTimer) clearInterval(pipTopTimer);
  pipTopTimer = setInterval(() => {
    if (!pipWin || pipWin.isDestroyed() || pipMove) return;
    pipWin.setAlwaysOnTop(true, "screen-saver");
    pipWin.moveTop();
  }, 3000);
}

function closePipWindow() {
  stopPipMove(false);
  if (pipWin && !pipWin.isDestroyed()) pipWin.destroy();
  pipWin = null;
}

function stopPipMove(save = true) {
  if (!pipMove) return;
  clearInterval(pipMove.timer);
  clearTimeout(pipMove.limit);
  pipMove = null;
  if (save && pipWin && !pipWin.isDestroyed()) pipWin.emit("moved");
}

ipcMain.on("pip-move-start", (event, mode) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  if (!pipWin || pipWin.isDestroyed()) return;
  stopPipMove(false);
  const start = screen.getCursorScreenPoint();
  const bounds = pipWin.getBounds();
  const resize = mode === "resize";
  const tick = () => {
    if (!pipWin || pipWin.isDestroyed()) return stopPipMove(false);
    const cur = screen.getCursorScreenPoint();
    const dx = cur.x - start.x;
    const dy = cur.y - start.y;
    if (resize) {
      // Canto de baixo à direita: o maior dos dois movimentos manda, 16:9.
      const byW = bounds.width + dx;
      const byH = (bounds.height + dy) * PIP_RATIO;
      const width = Math.round(Math.min(PIP_MAX_W, Math.max(PIP_MIN_W, Math.max(byW, byH))));
      pipWin.setBounds({ x: bounds.x, y: bounds.y, width, height: Math.round(width / PIP_RATIO) });
    } else {
      pipWin.setPosition(bounds.x + dx, bounds.y + dy);
    }
  };
  pipMove = {
    timer: setInterval(tick, 8),
    // Se o "soltou" se perder, para sozinho.
    limit: setTimeout(() => stopPipMove(), 60_000),
  };
});

ipcMain.on("pip-move-end", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  stopPipMove();
});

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
        btn.textContent = "Atualizar agora";
      } else {
        btn.style.display = "none";
      }
    });
  })();`;
}

// O Electron dá nome em inglês pras telas ("Screen 1", "Entire Screen").
function ptSourceName(name) {
  const n = String(name || "");
  const m = /^Screen\s*(\d+)$/i.exec(n.trim());
  if (m) return `Tela ${m[1]}`;
  if (/^entire screen$/i.test(n.trim())) return "Tela inteira";
  return n;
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
    name: ptSourceName(s.name),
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
      picker.webContents.send("picker-sources", { sources, audioApps, encoder: loadEncoderPref() });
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
      const encoder = response?.encoder === "cpu" ? "cpu" : "gpu";
      if (source) saveEncoderPref(encoder);
      settle(source ? { source, encoder } : null);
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

// Liga/desliga do seletor: transmitir pela placa de vídeo (padrão, se a
// pessoa nunca escolheu) ou pelo processador. Fica salvo entre aberturas.
const ENCODER_PREF_PATH = () => path.join(app.getPath("userData"), "encoder-pref.json");

function loadEncoderPref() {
  try {
    return JSON.parse(fs.readFileSync(ENCODER_PREF_PATH(), "utf8")).encoder === "cpu" ? "cpu" : "gpu";
  } catch {
    return "gpu";
  }
}

function saveEncoderPref(encoder) {
  try {
    fs.writeFileSync(ENCODER_PREF_PATH(), JSON.stringify({ encoder: encoder === "cpu" ? "cpu" : "gpu" }));
  } catch {
    // sem onde salvar: volta pra placa de vídeo na próxima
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

// Atalhos globais (mutar / ensurdecer), funcionando com o MacaCall em
// segundo plano, no meio do jogo, como no Discord. O site manda
// { mute: "Shift+Equal", deafen: "NumpadAdd", ... }: modificadores +
// KeyboardEvent.code da tecla física.
//
// Escuta o teclado do sistema todo com uiohook (hook de baixo nível que só
// observa: a tecla continua funcionando nos outros programas -- dá pra usar
// "+" sozinho sem perder o "+" no jogo). globalShortcut do Electron "rouba"
// a tecla do sistema inteiro, então só fica de reserva se o uiohook não
// carregar. Com a janela do MacaCall em foco quem trata é a própria página
// (sabe quando você está digitando no chat), então aqui ignora.
let shortcutMap = {};
let uiohook = null;
let uiohookKeys = null;
const pressedKeys = new Set();

const CODE_TO_UIOHOOK = (() => {
  const map = {};
  for (let c = 65; c <= 90; c++) map[`Key${String.fromCharCode(c)}`] = String.fromCharCode(c);
  for (let d = 0; d <= 9; d++) {
    map[`Digit${d}`] = String(d);
    map[`Numpad${d}`] = `Numpad${d}`;
  }
  for (let f = 1; f <= 24; f++) map[`F${f}`] = `F${f}`;
  for (const k of [
    "NumpadAdd", "NumpadSubtract", "NumpadMultiply", "NumpadDivide", "NumpadDecimal", "NumpadEnter",
    "Equal", "Minus", "Semicolon", "Comma", "Period", "Slash", "Backquote", "BracketLeft", "BracketRight",
    "Backslash", "Quote", "Space", "Enter", "Tab", "Backspace", "Insert", "Delete", "Home", "End",
    "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "CapsLock",
  ]) map[k] = k;
  return map;
})();

function startUiohook() {
  if (uiohook) return true;
  try {
    const mod = require("uiohook-napi");
    uiohookKeys = {};
    for (const [code, name] of Object.entries(CODE_TO_UIOHOOK)) {
      const keycode = mod.UiohookKey[name];
      if (keycode !== undefined) uiohookKeys[keycode] = code;
    }
    mod.uIOhook.on("keydown", (e) => {
      if (pressedKeys.has(e.keycode)) return; // tecla segurada repete keydown
      pressedKeys.add(e.keycode);
      const code = uiohookKeys[e.keycode];
      if (!code || !mainWindow || mainWindow.isDestroyed() || mainWindow.isFocused()) return;
      const mods = [];
      if (e.ctrlKey) mods.push("Ctrl");
      if (e.altKey) mods.push("Alt");
      if (e.shiftKey) mods.push("Shift");
      if (e.metaKey) mods.push("Meta");
      const combo = [...mods, code].join("+");
      for (const [action, wanted] of Object.entries(shortcutMap)) {
        if (wanted === combo) mainWindow.webContents.send("shortcut-triggered", action);
      }
    });
    mod.uIOhook.on("keyup", (e) => pressedKeys.delete(e.keycode));
    mod.uIOhook.start();
    uiohook = mod.uIOhook;
    return true;
  } catch (err) {
    console.error("uiohook indisponível, usando globalShortcut", err);
    return false;
  }
}

// Reserva: combo do site -> accelerator do Electron.
function comboToAccelerator(combo) {
  const parts = combo.split("+");
  const code = parts.pop();
  const mods = parts.map((m) => (m === "Meta" ? "Super" : m));
  const special = {
    Equal: "=", Minus: "-", Semicolon: ";", Comma: ",", Period: ".", Slash: "/", Backquote: "`",
    BracketLeft: "[", BracketRight: "]", Backslash: "\\", Quote: "'", NumpadAdd: "numadd",
    NumpadSubtract: "numsub", NumpadMultiply: "nummult", NumpadDivide: "numdiv", NumpadDecimal: "numdec",
    ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  };
  let key = special[code];
  if (!key && /^Key[A-Z]$/.test(code)) key = code.slice(3);
  if (!key && /^Digit\d$/.test(code)) key = code.slice(5);
  if (!key && /^Numpad\d$/.test(code)) key = `num${code.slice(6)}`;
  if (!key) key = code;
  return [...mods, key].join("+");
}

ipcMain.handle("shortcuts-set", (event, map) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return [];
  shortcutMap = {};
  for (const [action, combo] of Object.entries(map ?? {})) {
    if ((action === "mute" || action === "deafen") && typeof combo === "string" && combo) {
      shortcutMap[action] = combo;
    }
  }
  globalShortcut.unregisterAll();
  if (startUiohook()) return [];

  const failed = [];
  for (const [action, combo] of Object.entries(shortcutMap)) {
    let ok = false;
    try {
      ok = globalShortcut.register(comboToAccelerator(combo), () => {
        // Aqui a tecla é "roubada", nem a página recebe: dispara sempre.
        mainWindow?.webContents.send("shortcut-triggered", action);
      });
    } catch {
      ok = false;
    }
    if (!ok) failed.push(action);
  }
  return failed;
});

// Overlay (igual ao do Discord): quem está na call no cantinho da tela,
// por cima do jogo, com o anel verde de quem fala. Janela transparente,
// sempre no topo, que não pega foco nem clique (o mouse passa direto pro
// jogo). Só aparece em call e com a janela do MacaCall fora de foco.
// Funciona por cima de jogo em janela / tela cheia sem borda; em tela cheia
// exclusiva o Windows põe o jogo acima de qualquer janela.
const OVERLAY_W = 250;
const OVERLAY_ROW = 36;
const OVERLAY_MAX_ROWS = 12;
let overlayWin = null;
let overlayState = null;
let overlayTopTimer = null;

function overlayBounds(state) {
  const rows = Math.min(state.people.length, OVERLAY_MAX_ROWS) + (state.people.length > OVERLAY_MAX_ROWS ? 1 : 0);
  const height = rows * OVERLAY_ROW + 16;
  const area = screen.getPrimaryDisplay().workArea;
  const margin = 12;
  const right = state.corner.endsWith("right");
  const bottom = state.corner.startsWith("bottom");
  return {
    x: Math.round(right ? area.x + area.width - OVERLAY_W - margin : area.x + margin),
    y: Math.round(bottom ? area.y + area.height - height - margin : area.y + margin),
    width: OVERLAY_W,
    height,
  };
}

function ensureOverlayWindow() {
  if (overlayWin && !overlayWin.isDestroyed()) return overlayWin;
  overlayWin = new BrowserWindow({
    width: OVERLAY_W,
    height: 100,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "overlay-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  overlayWin.setIgnoreMouseEvents(true);
  overlayWin.setAlwaysOnTop(true, "screen-saver");
  overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWin.loadFile(path.join(__dirname, "overlay.html"));
  overlayWin.webContents.on("did-finish-load", () => {
    overlayWin?.webContents.send("overlay-state", overlayState);
  });
  overlayWin.on("closed", () => {
    overlayWin = null;
  });
  return overlayWin;
}

// Só com JOGO na frente: o helper nativo (--foreground) avisa qual janela
// está em primeiro plano e se ela cobre o monitor inteiro (tela cheia ou
// sem borda). Navegador, Explorer, players e o próprio MacaCall não contam.
// Sem o helper (fora do Windows): cai no jeito antigo (MacaCall fora de foco).
const NOT_GAMES = new Set(
  [
    "chrome.exe", "msedge.exe", "firefox.exe", "opera.exe", "opera_gx.exe", "brave.exe", "vivaldi.exe",
    "explorer.exe", "macacall.exe", "discord.exe", "code.exe", "vlc.exe", "mpc-hc64.exe", "mpc-be64.exe",
    "potplayermini64.exe", "mpv.exe", "spotify.exe", "whatsapp.exe", "obs64.exe", "teams.exe", "ms-teams.exe",
    "applicationframehost.exe", "searchhost.exe", "startmenuexperiencehost.exe", "lockapp.exe",
  ].map((n) => n.toLowerCase()),
);
let fgWatcher = null;
let fgInfo = null; // { pid, exe, full }

function startForegroundWatch() {
  if (fgWatcher || process.platform !== "win32" || !fs.existsSync(audiocapPath())) return;
  try {
    const child = spawn(audiocapPath(), ["--foreground"], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    fgWatcher = child;
    let buf = "";
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        try {
          fgInfo = JSON.parse(line);
        } catch {
          continue;
        }
        detectGame();
        refreshOverlay();
      }
    });
    child.on("exit", () => {
      if (fgWatcher === child) fgWatcher = null;
      fgInfo = null;
    });
  } catch {
    fgWatcher = null;
  }
}

function stopForegroundWatch() {
  if (!fgWatcher) return;
  try {
    fgWatcher.stdin.end();
    fgWatcher.kill();
  } catch {
    // já saiu
  }
  fgWatcher = null;
  fgInfo = null;
}

function gameInFront() {
  if (!fgWatcher) return mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused();
  if (!fgInfo || !fgInfo.full || fgInfo.pid === process.pid) return false;
  return !NOT_GAMES.has(String(fgInfo.exe || "").toLowerCase());
}

// "Jogando agora": jogo = janela em tela cheia/sem borda que não está na
// lista de não-jogos (a mesma regra do overlay). Depois de visto, continua
// "jogando" enquanto o processo existir, mesmo dando Alt+Tab.
let activityEnabled = false;
let currentGame = null; // { pid, name }
let gameAliveTimer = null;

function cleanGameName(info) {
  const tidy = (v) => String(v || "").replace(/\s+/g, " ").trim();
  const exe = String(info.exe || "").replace(/\.exe$/i, "");
  const title = tidy(info.title);
  const desc = tidy(info.desc);
  // Título da janela costuma ser o nome do jogo; descrição do exe é o plano B
  // (javaw etc. têm descrição genérica, por isso o título vem antes).
  let name = title && title.length <= 48 ? title : desc || title || exe;
  name = name.replace(/\s*\((tm|TM)\)/g, "").replace(/[™®]/g, "").trim();
  return name.slice(0, 40);
}

function sendGame() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("activity-game", currentGame ? currentGame.name : null);
  }
}

function setGame(game) {
  const same =
    (game === null && currentGame === null) ||
    (game && currentGame && game.pid === currentGame.pid && game.name === currentGame.name);
  if (same) return;
  currentGame = game;
  if (gameAliveTimer) clearInterval(gameAliveTimer);
  gameAliveTimer = null;
  if (game) {
    gameAliveTimer = setInterval(() => {
      try {
        process.kill(game.pid, 0);
      } catch {
        setGame(null);
      }
    }, 5000);
  }
  sendGame();
}

// Jogos conhecidos que costumam rodar em janela (não tela cheia), com o
// nome certinho. Chave = exe em minúsculas.
const KNOWN_GAMES = {
  "robloxplayerbeta.exe": "Roblox",
  "windows10universal.exe": "Roblox",
  "minecraft.windows.exe": "Minecraft",
  "javaw.exe": null, // só se o título disser Minecraft (ver abaixo)
  "cs2.exe": "Counter-Strike 2",
  "valorant-win64-shipping.exe": "VALORANT",
  "league of legends.exe": "League of Legends",
  "fortniteclient-win64-shipping.exe": "Fortnite",
  "gta5.exe": "GTA V",
  "gta5_enhanced.exe": "GTA V",
  "rocketleague.exe": "Rocket League",
  "r5apex.exe": "Apex Legends",
  "r5apex_dx12.exe": "Apex Legends",
  "dota2.exe": "Dota 2",
  "overwatch.exe": "Overwatch 2",
  "eldenring.exe": "Elden Ring",
  "amongus.exe": "Among Us",
  "fallguys_client_game.exe": "Fall Guys",
  "terraria.exe": "Terraria",
  "stardew valley.exe": "Stardew Valley",
  "rainbowsix.exe": "Rainbow Six Siege",
  "rainbowsix_vulkan.exe": "Rainbow Six Siege",
  "deadbydaylight-win64-shipping.exe": "Dead by Daylight",
  "cod.exe": "Call of Duty",
  "pubg-win64-shipping.exe": "PUBG",
  "tslgame.exe": "PUBG",
};
// Pastas de lojas de jogos: o que roda dali é jogo, mesmo em janela.
const GAME_DIRS = [
  "\\steamapps\\common\\",
  "\\epic games\\",
  "\\riot games\\",
  "\\roblox\\versions\\",
  "\\xboxgames\\",
  "\\gog galaxy\\games\\",
  "\\ea games\\",
  "\\ubisoft game launcher\\games\\",
  "\\battle.net\\",
];
// Launchers e afins que ficam nessas pastas mas não são o jogo.
const NOT_GAME_EXES = new Set([
  "steam.exe", "steamwebhelper.exe", "epicgameslauncher.exe", "riotclientservices.exe", "riotclientux.exe",
  "riotclientuxrender.exe", "leagueclient.exe", "leagueclientux.exe", "leagueclientuxrender.exe",
  "robloxplayerlauncher.exe", "battle.net.exe", "eadesktop.exe", "upc.exe", "galaxyclient.exe",
  "unitycrashhandler64.exe", "crashreportclient.exe",
]);

function gameFromForeground(info) {
  const exe = String(info.exe || "").toLowerCase();
  if (!exe || NOT_GAMES.has(exe) || NOT_GAME_EXES.has(exe)) return null;
  if (exe in KNOWN_GAMES) {
    const known = KNOWN_GAMES[exe];
    if (known) return known;
    // javaw: só conta como Minecraft quando o título diz.
    return /minecraft/i.test(String(info.title || "")) ? "Minecraft" : null;
  }
  const p = String(info.path || "").toLowerCase();
  if (GAME_DIRS.some((d) => p.includes(d))) return cleanGameName(info);
  if (info.full) return cleanGameName(info);
  return null;
}

function detectGame() {
  if (!activityEnabled || !fgInfo) return;
  if (!fgInfo.pid || fgInfo.pid === process.pid) return;
  // Mesmo jogo: só atualiza o nome se ainda não tinha.
  if (currentGame && currentGame.pid === fgInfo.pid) return;
  const name = gameFromForeground(fgInfo);
  if (name) setGame({ pid: fgInfo.pid, name });
}

ipcMain.on("activity-enable", (event, on) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  activityEnabled = Boolean(on);
  if (!activityEnabled) setGame(null);
  refreshOverlay();
  detectGame();
  sendGame();
});

function refreshOverlay() {
  const wanted =
    overlayState && overlayState.enabled && overlayState.people.length > 0 && mainWindow && !mainWindow.isDestroyed();
  // O vigia da janela em primeiro plano roda em call com overlay ligado ou
  // com o "Jogando agora" ligado (é um processo leve que olha 2x por segundo).
  if (wanted || activityEnabled) startForegroundWatch();
  else stopForegroundWatch();
  const show = wanted && gameInFront();

  if (!show) {
    if (overlayWin && !overlayWin.isDestroyed()) overlayWin.hide();
    if (overlayTopTimer) clearInterval(overlayTopTimer);
    overlayTopTimer = null;
    return;
  }
  const win = ensureOverlayWindow();
  win.setBounds(overlayBounds(overlayState));
  win.webContents.send("overlay-state", overlayState);
  if (!win.isVisible()) win.showInactive();
  // Jogo em tela cheia sem borda também fica "sempre no topo": reafirma de
  // tempos em tempos pra o overlay não sumir atrás dele.
  if (!overlayTopTimer) {
    overlayTopTimer = setInterval(() => {
      if (overlayWin && !overlayWin.isDestroyed() && overlayWin.isVisible()) {
        overlayWin.setAlwaysOnTop(true, "screen-saver");
        overlayWin.moveTop();
      }
    }, 3000);
  }
}

const OVERLAY_CORNERS = new Set(["top-left", "top-right", "bottom-left", "bottom-right"]);

// ---------------------------------------------------------------------------
// Aviso de quem entrou numa call: janelinha própria no canto de baixo à
// direita (acima da barra de tarefas), por cima de tudo, sem roubar o foco
// do jogo. O site decide quando avisar e manda { name, avatar, channelName,
// roomId, canJoin }. Some em 6 s (pausa com o mouse em cima).
// ---------------------------------------------------------------------------
let toastWin = null;
let toastTimer = null;
let toastData = null;
let toastHover = false;
const TOAST_W = 340;
const TOAST_H = 92;

function hideToast() {
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = null;
  if (toastWin && !toastWin.isDestroyed()) toastWin.hide();
}

function armToastTimer() {
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (toastHover) armToastTimer();
    else hideToast();
  }, 6000);
}

function ensureToastWindow() {
  if (toastWin && !toastWin.isDestroyed()) return toastWin;
  toastWin = new BrowserWindow({
    width: TOAST_W,
    height: TOAST_H,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, "join-toast-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  toastWin.setAlwaysOnTop(true, "screen-saver");
  toastWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  toastWin.loadFile(path.join(__dirname, "join-toast.html"));
  toastWin.on("closed", () => {
    toastWin = null;
  });
  return toastWin;
}

function showToast(data) {
  toastData = data;
  const win = ensureToastWindow();
  const area = screen.getPrimaryDisplay().workArea;
  win.setBounds({
    x: Math.round(area.x + area.width - TOAST_W - 8),
    y: Math.round(area.y + area.height - TOAST_H - 8),
    width: TOAST_W,
    height: TOAST_H,
  });
  const send = () => win.webContents.send("join-toast-show", data);
  if (win.webContents.isLoading()) win.webContents.once("did-finish-load", send);
  else send();
  if (!win.isVisible()) win.showInactive();
  win.moveTop();
  armToastTimer();
}

ipcMain.on("join-toast", (event, data) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || !data) return;
  showToast({
    name: String(data.name ?? "").slice(0, 40),
    channelName: String(data.channelName ?? "").slice(0, 40),
    roomId: String(data.roomId ?? "").slice(0, 60),
    avatar: typeof data.avatar === "string" && data.avatar.startsWith("data:image/") && data.avatar.length < 60000
      ? data.avatar
      : "",
    canJoin: Boolean(data.canJoin),
  });
});

ipcMain.on("join-toast-hover", (event, on) => {
  if (!toastWin || event.sender !== toastWin.webContents) return;
  toastHover = Boolean(on);
});

ipcMain.on("join-toast-action", (event, kind) => {
  if (!toastWin || event.sender !== toastWin.webContents) return;
  const data = toastData;
  hideToast();
  if (kind === "close" || !data || !mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (kind === "join") mainWindow.webContents.send("join-toast-join", data.roomId);
});

// "Copiar imagem" do chat pelo clipboard do próprio Windows (o do navegador
// depende de permissão e de foco). Recebe a imagem como data URL.
ipcMain.handle("clipboard-write-image", (event, dataUrl) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return false;
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/") || dataUrl.length > 40_000_000) return false;
  const img = nativeImage.createFromDataURL(dataUrl);
  if (img.isEmpty()) return false;
  clipboard.writeImage(img);
  return true;
});

ipcMain.on("focus-main-window", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

ipcMain.on("overlay-update", (event, state) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  if (!state || !Array.isArray(state.people)) {
    overlayState = null;
  } else {
    overlayState = {
      enabled: Boolean(state.enabled),
      corner: OVERLAY_CORNERS.has(state.corner) ? state.corner : "top-left",
      people: state.people.slice(0, 50).map((p) => ({
        name: String(p?.name ?? "").slice(0, 40),
        avatar: typeof p?.avatar === "string" && p.avatar.length < 20000 ? p.avatar : "",
        speaking: Boolean(p?.speaking),
        muted: Boolean(p?.muted),
        deafened: Boolean(p?.deafened),
      })),
    };
  }
  refreshOverlay();
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  stopForegroundWatch();
  try {
    uiohook?.stop();
  } catch {
    // já parado
  }
});
ipcMain.on("sysaudio-stop", () => stopAppAudio());

// ---------------------------------------------------------------------------
// Abrir com o Windows. Liga pela engrenagem do site (aba Windows) ou pelo
// menu da bandeja. Quando abre pelo Windows (argumento --autostart), começa
// escondido na bandeja se "Começar minimizado" estiver ligado (padrão).
// ---------------------------------------------------------------------------
const AUTOSTART_ARGS = ["--autostart"];
const APP_PREFS_PATH = () => path.join(app.getPath("userData"), "app-prefs.json");

function loadAppPrefs() {
  try {
    const raw = JSON.parse(fs.readFileSync(APP_PREFS_PATH(), "utf8"));
    return { startMinimized: raw.startMinimized !== false };
  } catch {
    return { startMinimized: true };
  }
}

function saveAppPrefs(prefs) {
  try {
    fs.writeFileSync(APP_PREFS_PATH(), JSON.stringify(prefs));
  } catch {
    // sem onde salvar
  }
}

function autostartState() {
  // Versões antigas ligavam sem o argumento; vale qualquer um dos dois.
  const withArgs = app.getLoginItemSettings({ args: AUTOSTART_ARGS }).openAtLogin;
  const plain = app.getLoginItemSettings().openAtLogin;
  return { openAtLogin: Boolean(withArgs || plain), startMinimized: loadAppPrefs().startMinimized };
}

function setAutostart(on) {
  app.setLoginItemSettings({ openAtLogin: false });
  app.setLoginItemSettings({ openAtLogin: Boolean(on), args: AUTOSTART_ARGS });
  if (tray) createTrayMenu();
}

ipcMain.handle("autostart-get", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return null;
  return autostartState();
});

ipcMain.handle("autostart-set", (event, patch) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return null;
  if (patch && typeof patch.openAtLogin === "boolean") setAutostart(patch.openAtLogin);
  if (patch && typeof patch.startMinimized === "boolean") {
    saveAppPrefs({ ...loadAppPrefs(), startMinimized: patch.startMinimized });
  }
  return autostartState();
});

function createTray() {
  tray = new Tray(nativeImage.createFromPath(ICON_PATH));
  tray.setToolTip("MacaCall");
  createTrayMenu();
  tray.on("click", () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}

function createTrayMenu() {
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
      checked: autostartState().openAtLogin,
      click: (item) => setAutostart(item.checked),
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
}

// Checks GitHub Releases (via the `publish` config in package.json) for a
// newer tagged version, downloads it in the background, and prompts to
// restart once it's ready -- no manual .exe download needed for updates
// after this first release. `manual` controls whether "you're already up
// to date" / errors get a dialog (tray menu click) or stay silent
// (the automatic startup check, which shouldn't nag on every launch).
let manualCheckInFlight = false;
let downloadedVersion = null;
let updateWin = null;
let updateWinState = null;

function sendUpdateStatus(data) {
  mainWindow?.webContents.send("update-status", data);
}

// Janela de atualização no visual do app (update.html): sem moldura, cantos
// arredondados, logo do gorila e a versão atual. Só abre quando o usuário
// pede pra verificar (bandeja); a checagem automática fica quieta e usa o
// botão "Atualizar agora" na barra de título.
function setUpdateWindow(state) {
  updateWinState = { current: app.getVersion(), ...state };
  if (updateWin && !updateWin.isDestroyed()) {
    updateWin.webContents.send("update-window-state", updateWinState);
    return;
  }
  const W = 380;
  const H = 172;
  updateWin = new BrowserWindow({
    width: W,
    height: H,
    ...centeredOnMain(W, H),
    parent: mainWindow ?? undefined,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "update-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  updateWin.setMenuBarVisibility(false);
  updateWin.loadFile(path.join(__dirname, "update.html"));
  updateWin.webContents.once("did-finish-load", () => {
    updateWin?.webContents.send("update-window-state", updateWinState);
    updateWin?.show();
  });
  updateWin.on("closed", () => {
    updateWin = null;
  });
}

function updateWindowOpen() {
  return Boolean(updateWin && !updateWin.isDestroyed());
}

ipcMain.on("update-window-action", (event, action) => {
  if (!updateWin || event.sender !== updateWin.webContents) return;
  if (action === "restart") {
    isQuitting = true;
    autoUpdater.quitAndInstall(true, true);
  } else if (action === "retry") {
    checkForUpdates({ manual: true });
  } else {
    updateWin.close();
  }
});

// Clicking the injected title-bar button (updateButtonScript above) is the
// one-click "just update it" flow -- quitAndInstall(true, true) is a
// silent/no-wizard install.
ipcMain.on("trigger-update", () => {
  isQuitting = true;
  autoUpdater.quitAndInstall(true, true);
});

function setupAutoUpdater() {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on("update-available", (info) => {
    sendUpdateStatus({ state: "downloading", version: info.version });
    if (updateWindowOpen()) setUpdateWindow({ state: "downloading", version: info.version, percent: 0 });
    manualCheckInFlight = false;
  });

  autoUpdater.on("download-progress", (progress) => {
    if (updateWindowOpen() && updateWinState?.state === "downloading") {
      setUpdateWindow({ ...updateWinState, percent: progress.percent });
    }
  });

  autoUpdater.on("update-downloaded", (info) => {
    downloadedVersion = info.version;
    // Sem modal interrompendo: o botão da barra de título acende e a janela
    // de atualização (se aberta) mostra "Reiniciar agora".
    sendUpdateStatus({ state: "ready", version: info.version });
    if (updateWindowOpen()) setUpdateWindow({ state: "ready", version: info.version });
  });

  autoUpdater.on("error", () => {
    if (manualCheckInFlight || updateWindowOpen()) setUpdateWindow({ state: "error" });
    manualCheckInFlight = false;
  });

  autoUpdater.on("update-not-available", () => {
    if (manualCheckInFlight) setUpdateWindow({ state: "latest" });
    manualCheckInFlight = false;
  });

  // Silent check on startup -- only surfaces UI once an update actually
  // finishes downloading (the title-bar button).
  checkForUpdates({ manual: false });
}

function checkForUpdates({ manual }) {
  if (manual && downloadedVersion) {
    setUpdateWindow({ state: "ready", version: downloadedVersion });
    return;
  }
  manualCheckInFlight = manual;
  if (manual) setUpdateWindow({ state: "checking" });
  // Errors surface through the "error" event below (electron-updater fires
  // both that and a rejected promise for the same failure) -- catching here
  // too would just double the dialog.
  autoUpdater.checkForUpdates().catch(() => {});
}
