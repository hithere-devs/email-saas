import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { anonymous } from "better-auth/plugins/anonymous";
import { getDb } from "./db";
import * as schema from "./db/schema";
import { authSecret, env, googleEnabled, sampleMailboxEnabled } from "./env";

/** Read, label, trash and send. It does not allow deleting mail for good. */
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";

function createAuth() {
  return betterAuth({
    appName: "Hithere Mail",
    baseURL: env().APP_URL,
    secret: authSecret(),
    database: drizzleAdapter(getDb(), { provider: "pg", schema }),
    emailAndPassword: { enabled: true, minPasswordLength: 10 },
    socialProviders: googleEnabled()
      ? {
          google: {
            clientId: env().GOOGLE_CLIENT_ID as string,
            clientSecret: env().GOOGLE_CLIENT_SECRET as string,
            // Empty means the standard address. app.ts sends any other one to the same place.
            redirectURI: env().GOOGLE_REDIRECT_URI,
            scope: [GMAIL_SCOPE],
            // Offline access lets us sync while nobody has the app open.
            accessType: "offline",
            prompt: "select_account consent",
          },
        }
      : {},
    account: {
      encryptOAuthTokens: true,
      accountLinking: {
        // Signing in with Google must never open an account someone else made with the same address.
        // Linking only happens when a signed-in person asks for it.
        disableImplicitLinking: true,
        allowDifferentEmails: true,
      },
    },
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
