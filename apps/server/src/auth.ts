import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { anonymous } from "better-auth/plugins/anonymous";
import { getDb } from "./db";
import * as schema from "./db/schema";
import { authSecret, env, sampleMailboxEnabled } from "./env";

function createAuth() {
  return betterAuth({
    appName: "Hithere Mail",
    baseURL: env().APP_URL,
    secret: authSecret(),
    database: drizzleAdapter(getDb(), { provider: "pg", schema }),
    emailAndPassword: { enabled: true, minPasswordLength: 10 },
    // Sample mailbox visitors get a throwaway account. See worker.ts for cleanup.
    plugins: sampleMailboxEnabled()
      ? [anonymous({ generateName: () => "Sam Rivera", disableDeleteAnonymousUser: true })]
      : [],
  });
}

let instance: ReturnType<typeof createAuth> | undefined;
export function getAuth() {
  instance ??= createAuth();
  return instance;
}

export async function currentUser(request: Request) {
  const found = await getAuth().api.getSession({ headers: request.headers });
  return found?.user ?? null;
}
