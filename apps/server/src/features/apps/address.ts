import { env } from "../../env";

/** What an app can be allowed to do. The person's own setting can allow less, never more. */
export const appScopes = ["mail:read", "mail:draft", "mail:file"] as const;

const isHere = (host: string) => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(host);
/** Signing in to other apps is only safe over an encrypted line, or on this very computer. */
export function appsPossible() {
  const { protocol, hostname } = new URL(env().APP_URL);
  return protocol === "https:" || isHere(hostname);
}
/** What people paste into Claude or ChatGPT. */
export const appsAddress = () => new URL("/mcp", env().APP_URL).href;
