// Simple site-wide password protection.
// The auth cookie stores SHA-256(password + secret) so the raw password
// is never stored in the cookie itself. Works in both the Node.js and
// Edge runtimes since it only uses the Web Crypto API (no `Buffer`).

export const AUTH_COOKIE_NAME = "yumego_auth";

function bytesToHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function computeToken(password: string, secret: string): Promise<string> {
  const data = new TextEncoder().encode(`${password}:${secret}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(digest);
}

export async function checkPassword(candidate: string): Promise<boolean> {
  const expected = process.env.APP_PASSWORD;
  return !!expected && candidate === expected;
}

export async function createAuthToken(): Promise<string> {
  const password = process.env.APP_PASSWORD;
  const secret = process.env.SESSION_SECRET;
  if (!password || !secret) {
    throw new Error("Missing APP_PASSWORD or SESSION_SECRET env vars");
  }
  return computeToken(password, secret);
}

export async function isValidAuthToken(token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const expected = await createAuthToken();
  return token === expected;
}

// ---------------------------------------------------------------------
// Staff access (Thai staff who may only use the 入退出記録 page).
//
// A second, separate credential: its own code (STAFF_CODE env var, never
// written into source because this repo is public) and its own cookie.
// The token is salted with a "staff:" prefix so it can never equal the
// main app token, even if both codes happened to be the same. proxy.ts
// only lets this cookie reach the /staff page and a short allowlist of
// outings APIs -- it does not open the rest of the app.
// If STAFF_CODE is not set, staff access is simply off.
// ---------------------------------------------------------------------

export const STAFF_COOKIE_NAME = "yumego_staff";

export async function checkStaffCode(candidate: string): Promise<boolean> {
  const expected = process.env.STAFF_CODE;
  return !!expected && candidate === expected;
}

export async function createStaffToken(): Promise<string> {
  const code = process.env.STAFF_CODE;
  const secret = process.env.SESSION_SECRET;
  if (!code || !secret) {
    throw new Error("Missing STAFF_CODE or SESSION_SECRET env vars");
  }
  return computeToken(`staff:${code}`, secret);
}

export async function isValidStaffToken(token: string | undefined): Promise<boolean> {
  if (!token || !process.env.STAFF_CODE) return false;
  const expected = await createStaffToken();
  return token === expected;
}
