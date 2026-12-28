// Shared by setup.mjs and set.mjs: the two command line tools, the server and its settings.
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let place = {};
export const connect = (options) => {
  place = options;
};
const run = (tool, args, { input } = {}) =>
  execFileSync(tool, args, {
    encoding: "utf8",
    input,
    env: { ...process.env, AWS_PAGER: "" },
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "inherit"],
  }).trim();

export const awsIn = (region, ...args) =>
  run("aws", [...args, "--region", region, ...(place.profile ? ["--profile", place.profile] : [])]);
export const aws = (...args) => awsIn(place.region, ...args);
export const gh = (...args) => {
  const options = typeof args.at(-1) === "object" ? args.pop() : {};
  return run("gh", args, options);
};

const settingsName = () => `/${place.stack}/settings`;
export function readSettings() {
  const names = aws(
    "ssm",
    "describe-parameters",
    "--parameter-filters",
    `Key=Name,Values=${settingsName()}`,
    "--query",
    "Parameters[].Name",
    "--output",
    "text",
  );
  if (!names) return {};
  const text = aws(
    "ssm",
    "get-parameter",
    "--name",
    settingsName(),
    "--with-decryption",
    "--query",
    "Parameter.Value",
    "--output",
    "text",
  );
  return Object.fromEntries(
    text.split("\n").flatMap((line) => {
      const [, name, value] = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/) ?? [];
      return name ? [[name, value]] : [];
    }),
  );
}
/** Saved encrypted. Given in a file, so the values never show up in the list of running programs. */
export function writeSettings(settings) {
  const lines = Object.entries(settings).flatMap(([name, value]) =>
    value ? `${name}=${value}` : [],
  );
  const file = join(tmpdir(), `hithere-settings-${process.pid}.json`);
  try {
    writeFileSync(
      file,
      JSON.stringify({
        Name: settingsName(),
        Type: "SecureString",
        Overwrite: true,
        Value: `${lines.join("\n")}\n`,
      }),
      { mode: 0o600 },
    );
    aws("ssm", "put-parameter", "--cli-input-json", `file://${file}`);
  } finally {
    rmSync(file, { force: true });
  }
}
/** Starts the current version again, so it picks up changed settings. */
export function restart(machine) {
  execFileSync("bash", [join(import.meta.dirname, "send.sh")], {
    stdio: "inherit",
    env: {
      ...process.env,
      MACHINE: machine,
      REGION: place.region,
      SETTINGS: settingsName(),
      IMAGE: "",
      ...(place.profile && { AWS_PROFILE: place.profile }),
    },
  });
}
