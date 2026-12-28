// Creates your own small server on AWS and connects this repository to it, so every push deploys.
// Usage: node deploy/setup.mjs --profile <name> --region <region>
//        Run it again at any time to apply changes in deploy/aws.yml. Settings on the server stay.
// Needs the AWS CLI and the GitHub CLI, both signed in.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { aws, connect, gh, readSettings, writeSettings } from "./aws.mjs";

const { values: options } = parseArgs({
  options: {
    profile: { type: "string" },
    region: { type: "string", default: "ap-south-2" },
    stack: { type: "string", default: "hithere-mail" },
    branch: { type: "string", default: "v2" },
    type: { type: "string", default: "t4g.small" },
  },
});
connect(options);
const root = join(import.meta.dirname, "..");
const { stack, region, branch } = options;
const one = (...args) => aws(...args, "--output", "text");

const exists = one(
  "cloudformation",
  "list-stacks",
  "--query",
  `StackSummaries[?StackName=='${stack}'&&StackStatus!='DELETE_COMPLETE'].StackStatus`,
);
const parameters = [`InstanceType=${options.type}`];
if (!exists) {
  const repository = gh("repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner");
  const vpc = one(
    "ec2",
    "describe-vpcs",
    "--filters",
    "Name=isDefault,Values=true",
    "--query",
    "Vpcs[0].VpcId",
  );
  // The first zone that has this kind of machine.
  const zones = one(
    "ec2",
    "describe-instance-type-offerings",
    "--location-type",
    "availability-zone",
    "--filters",
    `Name=instance-type,Values=${options.type}`,
    "--query",
    "InstanceTypeOfferings[].Location",
  )
    .split(/\s+/)
    .sort();
  const [subnet, zone] = one(
    "ec2",
    "describe-subnets",
    "--filters",
    `Name=vpc-id,Values=${vpc}`,
    "Name=default-for-az,Values=true",
    `Name=availability-zone,Values=${zones[0]}`,
    "--query",
    "Subnets[0].[SubnetId,AvailabilityZone]",
  ).split(/\s+/);
  const image = one(
    "ssm",
    "get-parameter",
    "--name",
    "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64",
    "--query",
    "Parameter.Value",
  );
  const addresses = one(
    "ec2",
    "describe-managed-prefix-lists",
    "--filters",
    "Name=prefix-list-name,Values=com.amazonaws.global.cloudfront.origin-facing",
    "--query",
    "PrefixLists[0].PrefixListId",
  );
  const providers = one(
    "iam",
    "list-open-id-connect-providers",
    "--query",
    "OpenIDConnectProviderList[].Arn",
  );
  parameters.push(
    `Repository=${repository}`,
    `Branch=${branch}`,
    `Image=${image}`,
    `Vpc=${vpc}`,
    `Subnet=${subnet}`,
    `Zone=${zone}`,
    `CloudFrontAddresses=${addresses}`,
    `CreateGitHubProvider=${providers.includes("token.actions.githubusercontent.com") ? "no" : "yes"}`,
  );
}
console.log(exists ? "Updating the server." : "Creating the server. This takes about ten minutes.");
aws(
  "cloudformation",
  "deploy",
  "--stack-name",
  stack,
  "--template-file",
  join(root, "deploy/aws.yml"),
  "--capabilities",
  "CAPABILITY_IAM",
  "--no-fail-on-empty-changeset",
  "--parameter-overrides",
  ...parameters,
);

const outputs = Object.fromEntries(
  JSON.parse(
    aws("cloudformation", "describe-stacks", "--stack-name", stack, "--query", "Stacks[0].Outputs"),
  ).map((o) => [o.OutputKey, o.OutputValue]),
);

// What this computer already uses goes along: the Google connection, and the secret that the saved
// sign-ins are encrypted with. Values that are on the server already are never replaced.
const local = existsSync(join(root, ".env")) ? readFileSync(join(root, ".env"), "utf8") : "";
const mine = (name) => local.match(new RegExp(`^${name}=(.+)$`, "m"))?.[1]?.trim();
const secretFile = join(root, "apps/server/.data/auth-secret");
const settings = {
  POSTGRES_PASSWORD: randomBytes(24).toString("hex"),
  BETTER_AUTH_SECRET:
    mine("BETTER_AUTH_SECRET") ??
    (existsSync(secretFile)
      ? readFileSync(secretFile, "utf8").trim()
      : randomBytes(32).toString("base64")),
  GOOGLE_CLIENT_ID: mine("GOOGLE_CLIENT_ID"),
  GOOGLE_CLIENT_SECRET: mine("GOOGLE_CLIENT_SECRET"),
  SIGN_UPS: "off",
  AI_BASE_URL: "bedrock://ap-south-1",
  AI_MODEL: "qwen.qwen3-235b-a22b-2507-v1:0",
  AGENT_MODEL: "deepseek.v3.2",
  ...readSettings(),
  APP_URL: outputs.Address,
};
writeSettings(settings);

const variable = (name, value) => gh("variable", "set", name, "--body", value);
const secret = (name, value) => gh("secret", "set", name, { input: value });
// Build logs of a public repository are public, so whatever points at the server is a secret.
secret("AWS_DEPLOY_ROLE", outputs.DeployRole);
secret("AWS_REGISTRY", outputs.Registry);
secret("AWS_MACHINE", outputs.Machine);
secret("APP_ADDRESS", outputs.Address);
variable("AWS_REGION", region);
variable("AWS_SETTINGS", `/${stack}/settings`);
variable("DEPLOY", "on");

console.log(`
Your address: ${outputs.Address}
Every push to ${branch} now deploys there.

One step is left for you, in the Google console, under Clients: add this redirect address.
${outputs.Address}/api/auth/callback/google`);
