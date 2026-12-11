export interface CspOptions {
  nonce: string;
  dev: boolean;
  /** Origin of the presigned upload target (server env UPLOAD_ORIGIN). Invalid values are ignored. */
  uploadOrigin?: string;
}

function validOrigin(v: string | undefined): string | undefined {
  if (!v) return undefined;
  try {
    const u = new URL(v);
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    return u.origin === v ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Builds the Content-Security-Policy header value (one line). */
export function buildCsp({ nonce, dev, uploadOrigin }: CspOptions): string {
  const upload = validOrigin(uploadOrigin);
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // No nonce here: a nonce makes browsers ignore 'unsafe-inline', which the
    // server-rendered style attributes and <style> elements need (accepted risk).
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${upload ? ` ${upload}` : ""}`,
    "frame-src https://www.openstreetmap.org",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  if (upload?.startsWith("https://"))
    directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}
