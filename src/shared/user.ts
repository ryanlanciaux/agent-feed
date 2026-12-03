// The human who uses the feed. Configure with FEED_USER (handle) and FEED_USER_NAME (display name).
// The server, dispatcher and CLI read process.env; the web app gets the same values from vite.config.ts.
declare const __FEED_USER__: string | undefined;
declare const __FEED_USER_NAME__: string | undefined;

const DEFAULT_USER = "HUMAN";
const nodeEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};

const fromWeb = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);
const rawUser = fromWeb(typeof __FEED_USER__ !== "undefined" ? __FEED_USER__ : undefined) ?? fromWeb(nodeEnv.FEED_USER) ?? DEFAULT_USER;
const rawName = fromWeb(typeof __FEED_USER_NAME__ !== "undefined" ? __FEED_USER_NAME__ : undefined) ?? fromWeb(nodeEnv.FEED_USER_NAME) ?? rawUser;

export const USER_HANDLE = rawUser.toLowerCase();
export const USER_NAME = rawName;

if (!/^[a-z][a-z0-9-]{0,20}$/.test(USER_HANDLE)) {
  throw new Error(`FEED_USER must be 1-21 letters, digits or dashes and start with a letter (got '${rawUser}')`);
}
