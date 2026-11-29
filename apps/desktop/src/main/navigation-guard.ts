/**
 * The main window is frameless and the renderer draws its own title bar, so if
 * the window ever navigates away from the app there is nothing left to close
 * it with. The usual way that happens: a file dropped anywhere outside a drop
 * target makes Chromium load it (an image, a PDF, a text file), replacing the
 * whole UI. Main-frame navigations are therefore pinned to the app itself.
 */

/** True when `target` is the app's own page: same file, or same dev-server origin. Hash and query don't count. */
export function isAppNavigation(target: string, appUrl: string): boolean {
  let to: URL;
  let app: URL;
  try {
    to = new URL(target);
    app = new URL(appUrl);
  } catch {
    return false;
  }
  if (app.protocol === "file:") {
    return to.protocol === "file:" && safeDecode(to.pathname) === safeDecode(app.pathname);
  }
  return to.origin === app.origin;
}

/** A web link worth handing to the system browser. Never `file:` — opening a dropped file would run it. */
export function isExternalWebUrl(target: string): boolean {
  try {
    const { protocol } = new URL(target);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function safeDecode(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
