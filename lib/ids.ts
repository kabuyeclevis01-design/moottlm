/**
 * A v4 UUID that also works outside a secure context.
 *
 * `crypto.randomUUID` is only exposed on HTTPS and localhost. A phone opening
 * the dev server over plain HTTP on the LAN therefore gets `undefined` and
 * calling it throws — which is how "Bring your own case" used to white-screen
 * on mobile. `crypto.getRandomValues` has no secure-context requirement, so
 * build the UUID from that instead.
 */
export function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    // Last resort for ancient browsers; only formatting matters here.
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  // RFC 4122 version 4, variant 1.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}
