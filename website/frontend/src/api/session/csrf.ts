/** Reads a JS-readable cookie, e.g. `yb_csrf`. Returns null on the server or when absent. */
export function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  for (const part of document.cookie.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      const value = decodeURIComponent(part.slice(i + 1).trim());
      return value || null;
    }
  }
  return null;
}
