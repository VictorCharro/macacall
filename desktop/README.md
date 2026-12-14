# MacaCall Desktop

A native Windows shell around https://macacall.vercel.app -- same idea as
Discord's own Electron client: a window pointed at the real site, with an
app icon, a dark title bar matching the web app, a system tray icon
(minimizes there instead of quitting), and native Windows notifications for
whatever the site already pushes via the Notification/Push API.

This does **not** run the Next.js server locally -- it's a thin native
wrapper around the already-deployed site, so there's nothing to keep in
sync here when the web app changes; a rebuild is only needed for changes
to this folder itself (window behavior, tray, icon).

## Run it locally (dev)

```bash
cd desktop
npm install
npm start
```

## Build the Windows installer

```bash
cd desktop
npm install
npm run dist
```

The installer (`.exe`) shows up in `desktop/dist/`. It isn't code-signed, so
Windows SmartScreen will warn on first run -- click "Mais informações" ->
"Executar assim mesmo". A real code-signing certificate (~US$200-400/year)
removes that warning if this ever needs to go out more broadly.

## Releasing an update

Automatic: every push to `master` that touches `desktop/` runs the
"Desktop release" workflow (`.github/workflows/desktop-release.yml`) on a
Windows runner. It compiles `native/audiocap.cpp` with MSVC, bumps the patch
version, runs `npm run dist` and publishes the installer, `latest.yml` and
the blockmap to GitHub Releases (tag `desktop-v<version>`). Installed apps
pick it up through the auto-updater. Site-only changes need no release,
since the app loads the deployed site.

## Auto-update

Wired through `electron-updater` (see `setupAutoUpdater()` in `main.js`):
checks silently on startup, downloads a newer version in the background,
and asks to restart once it's ready. The tray's "Verificar atualizações"
does the same check on demand, but (unlike the silent startup check) tells
you if you're already current or if the check failed.

## Screen sharing

`getDisplayMedia()` needs help from the shell in Electron -- a regular
browser shows its own screen/window picker automatically, Electron doesn't.
Handled in `main.js` via `session.setDisplayMediaRequestHandler` +
`desktopCapturer.getSources()`, with our own small picker window
(`picker.html` + `picker-preload.js`) instead of Electron's built-in
`useSystemPicker` option -- that one only hands off to the OS's native
picker on fairly recent Windows/macOS, and silently shows nothing at all
otherwise, which looks identical to "the button just does nothing" from
the user's side. Also needs `session.setPermissionCheckHandler` to allow
`"display-capture"` **in addition to** `setPermissionRequestHandler` --
missing it from either one blocks the whole thing silently, no error.

## Files

- `main.js` -- Electron main process: window, tray, single-instance lock,
  screen-share picker, per-app share audio, global shortcuts (uiohook),
  game overlay, "Jogando agora" detection, join toast, autostart, clipboard,
  auto-update window.
- `preload.js` -- the only bridge the site sees (`window.macacallDesktop`):
  overlay, shortcuts, system audio, activity, share source names, join
  toast, autostart, clipboard, focus.
- `picker.html` / `picker-preload.js` -- screen/window picker with the
  per-app audio checkboxes.
- `overlay.html` / `overlay-preload.js` -- in-game overlay (who is in the
  call, who is talking).
- `join-toast.html` / `join-toast-preload.js` -- "Fulano entrou em Call"
  popup with the "Entrar na call" button.
- `update.html` / `update-preload.js` -- update window.
- `native/audiocap.cpp` (+ built `macacall-audiocap.exe`) -- helper for
  per-process audio capture (`--capture`), audio session list (`--list`)
  and foreground window watch (`--foreground`).
- `icon.ico`, `logo.png` -- app icons.
