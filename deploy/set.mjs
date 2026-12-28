// Changes one setting on the server, such as an AI or search key, and starts the app again with it.
// The value is typed or pasted without showing up on the screen, in the history or anywhere else.
// Usage: node deploy/set.mjs BRAVE_API_KEY --profile <name> --region <region>
//        An empty value removes the setting. Without a name it lists which settings there are.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { aws, connect, readSettings, writeSettings } from "./aws.mjs";

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    profile: { type: "string" },
    region: { type: "string", default: "ap-south-2" },
    stack: { type: "string", default: "hithere-mail" },
  },
});
connect(options);
const settings = readSettings();
const [name] = positionals;
if (!name) {
  console.log(Object.keys(settings).sort().join("\n"));
  process.exit(0);
}
if (!/^[A-Z][A-Z0-9_]+$/.test(name)) throw new Error("A name looks like BRAVE_API_KEY.");
if (["POSTGRES_PASSWORD", "BETTER_AUTH_SECRET", "APP_URL"].includes(name))
  throw new Error("Changing that one would lock you out of your own data.");

const quiet = new Writable({ write: (_chunk, _encoding, done) => done() });
const prompt = createInterface({ input: process.stdin, output: quiet, terminal: true });
process.stdout.write(`Value for ${name} (it stays invisible): `);
const value = (await prompt.question("")).trim();
prompt.close();
console.log();

if (value) settings[name] = value;
else delete settings[name];
writeSettings(settings);
const machine = aws(
  "cloudformation",
  "describe-stacks",
  "--stack-name",
  options.stack,
  "--query",
  "Stacks[0].Outputs[?OutputKey=='Machine'].OutputValue",
  "--output",
  "text",
);
execFileSync("bash", [join(import.meta.dirname, "send.sh")], {
  stdio: "inherit",
  env: {
    ...process.env,
    MACHINE: machine,
    REGION: options.region,
    SETTINGS: `/${options.stack}/settings`,
    IMAGE: "",
    ...(options.profile && { AWS_PROFILE: options.profile }),
  },
});
