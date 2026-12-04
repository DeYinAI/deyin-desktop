import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BrowserWindow, shell, webContents } from "electron";
import { colors } from "@deyin/branding";
import { loadAppIcon } from "./app-icon.js";
import { isAppNavigation, isExternalWebUrl } from "./navigation-guard.js";
import { isAppQuitting, logShutdown } from "./shutdown.js";

let mainWindow: BrowserWindow | null = null;

/** The primary application window, if one exists. */
export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

/** Tear down embedded webviews and stop navigation before the window is destroyed. */
function prepareWindowForClose(window: BrowserWindow): void {
  try {
    window.webContents.stop();
  } catch {
    // window may already be destroyed
  }

  // Guest webviews can keep renderer/GPU processes alive on Windows after close.
  for (const guest of webContents.getAllWebContents()) {
    if (guest.hostWebContents?.id === window.webContents.id) {
      try {
        guest.close();
      } catch {
        // ignore per-guest teardown errors
      }
    }
  }
}

/** Create the main application window: frameless with a custom title bar. */
export function createMainWindow(): BrowserWindow {
  const icon = loadAppIcon();
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 620,
    show: false,
    backgroundColor: colors.bg,
    title: "Deyin",
    ...(icon.isEmpty() ? {} : { icon }),
    // The renderer draws its own top bar with window controls.
    frame: process.platform === "darwin",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : undefined,
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      // The workspace Browser tab renders remote pages in an isolated <webview>.
      webviewTag: true,
    },
  });

  mainWindow = window;

  // Show the window as soon as it is paintable, but never leave the user with a
  // process that has no visible window: under WSLg and some remote compositors
  // `ready-to-show` never fires, so a fallback timer and the first paint both
  // reveal it. Showing twice is harmless.
  let revealed = false;
  const reveal = () => {
    if (revealed || window.isDestroyed()) return;
    revealed = true;
    window.show();
    window.focus();
  };
  window.once("ready-to-show", reveal);
  window.webContents.once("did-finish-load", reveal);
  const revealTimer = setTimeout(reveal, 3000);
  window.once("closed", () => clearTimeout(revealTimer));

  window.on("close", () => {
    logShutdown("window-close", { quitting: isAppQuitting() });
    prepareWindowForClose(window);
  });

  window.on("closed", () => {
    logShutdown("window-closed");
    if (mainWindow === window) mainWindow = null;
  });

  // Open external links in the system browser, never in-app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http")) shell.openExternal(url);
    return { action: "deny" };
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  const rendererFile = join(import.meta.dirname, "../renderer/index.html");
  const appUrl = devUrl ?? pathToFileURL(rendererFile).href;

  // The window has no native frame, so a navigation away from the app leaves no
  // way to close it. Dropping a file outside a drop target is enough to trigger
  // one (Chromium opens the file in place of the UI). Pin the main frame to the
  // app; web links go to the system browser instead. <webview> guests are
  // separate contents and navigate freely.
  window.webContents.on("will-navigate", (event, url) => {
    if (isAppNavigation(url, appUrl)) return;
    event.preventDefault();
    if (isExternalWebUrl(url)) shell.openExternal(url);
  });

  window.webContents.on("console-message", (_event, level, message, line, sourceId) => {
    if (devUrl || level >= 2) {
      console.log(`[renderer console ${level}] ${message} (${sourceId}:${line})`);
    }
  });
  window.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
    console.error(`[renderer fail-load] ${errorCode}: ${errorDescription} on ${validatedURL}`);
  });

  if (devUrl) {
    window.loadURL(devUrl);
  } else {
    window.loadFile(rendererFile);
  }

  return window;
}
