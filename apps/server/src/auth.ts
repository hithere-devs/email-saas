import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { anonymous } from "better-auth/plugins/anonymous";
import { jwt } from "better-auth/plugins/jwt";
import { getDb } from "./db";
import * as schema from "./db/schema";
import { authSecret, env, googleEnabled, microsoftEnabled, sampleMailboxEnabled } from "./env";
import { appScopes, appsAddress, appsPossible } from "./features/apps/address";
import { claimInvite, joinWith } from "./features/team/door";

/** Read, label, trash and send. It does not allow deleting mail for good. */
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";

/** Read, move and send. Reading and writing drafts comes with the first. */
export const OUTLOOK_SCOPE = "https://graph.microsoft.com/Mail.ReadWrite";
const OUTLOOK_SCOPES = [OUTLOOK_SCOPE, "https://graph.microsoft.com/Mail.Send"];

/** On a private server only the first person can make an account. */
export async function signUpsOpen() {
  if (!/^(off|0|false)$/i.test(env().SIGN_UPS ?? "")) return true;
  const [someone] = await getDb().select({ id: schema.user.id }).from(schema.user).limit(1);
  return !someone;
}

function createAuth() {
  return betterAuth({
    appName: "Hithere Mail",
    baseURL: env().APP_URL,
    secret: authSecret(),
    database: drizzleAdapter(getDb(), { provider: "pg", schema }),
    emailAndPassword: { enabled: true, minPasswordLength: 10 },
    socialProviders: {
      ...(googleEnabled() && {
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
      }),
      ...(microsoftEnabled() && {
        microsoft: {
          clientId: env().MICROSOFT_CLIENT_ID as string,
          clientSecret: env().MICROSOFT_CLIENT_SECRET as string,
          tenantId: env().MICROSOFT_TENANT ?? "common",
          scope: OUTLOOK_SCOPES,
          prompt: "select_account",
          disableProfilePhoto: true,
          // Only for adding a mailbox to an account that is here. It never makes a new one.
          disableSignUp: true,
        },
      }),
    },
    account: {
      encryptOAuthTokens: true,
      accountLinking: {
        // Signing in with Google must never open an account someone else made with the same address.
        // Linking only happens when a signed-in person asks for it.
        disableImplicitLinking: true,
        allowDifferentEmails: true,
      },
    },
    // Every way of getting an account ends here: a password, Google, or a sample visitor.
    databaseHooks: {
      user: {
        create: {
          before: async (person, context) => {
            // An invitation to a shared mailbox lets one person in. See features/team/door.ts.
            const invited = await claimInvite(person, context?.headers);
            if (!invited && !(await signUpsOpen()))
              throw new APIError("FORBIDDEN", {
                code: "SIGN_UPS_CLOSED",
                message: "This server is private. Nobody new can join.",
              });
          },
          after: async (person, context) => joinWith(person, context?.headers),
        },
      },
    },
    // Would hand out tokens to anyone who is signed in. Only apps that asked properly get one.
    disabledPaths: ["/token"],
    plugins: [
      // Sample mailbox visitors get a throwaway account. See worker.ts for cleanup.
      ...(sampleMailboxEnabled()
        ? [anonymous({ generateName: () => "Sam Rivera", disableDeleteAnonymousUser: true })]
        : []),
      ...(appsPossible()
        ? [
            jwt({ disableSettingJwtHeader: true }),
            mcp({
              loginPage: "/sign-in",
              consentPage: "/allow",
              resource: appsAddress(),
              scopes: ["openid", "profile", "offline_access", ...appScopes],
              // Apps introduce themselves with an address, or the older way, by registering.
              allowDynamicClientRegistration: true,
              allowUnauthenticatedClientRegistration: true,
              clientRegistrationDefaultScopes: ["offline_access", ...appScopes],
              clientRegistrationAllowedScopes: [
                "openid",
                "profile",
                "offline_access",
                ...appScopes,
              ],
              clientRegistrationDefaultApplicationType: "infer",
            }),
            cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
          ]
        : []),
    ],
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
