// Puts the relay on AWS: one function, one table, one public address. Costs next to nothing.
// Usage: node apps/relay/deploy.mjs --profile <name> --region <region>
//        Add --check to let AWS check it without creating anything, or --remove to take it down.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    profile: { type: "string" },
    region: { type: "string", default: "ap-south-1" },
    stack: { type: "string", default: "hithere-mail-relay" },
    check: { type: "boolean", default: false },
    remove: { type: "boolean", default: false },
  },
});
const { region, stack } = values;
const aws = (...args) =>
  execFileSync(
    "aws",
    [...args, "--region", region, ...(values.profile ? ["--profile", values.profile] : [])],
    {
      encoding: "utf8",
      env: { ...process.env, AWS_PAGER: "" },
      stdio: ["ignore", "pipe", "inherit"],
    },
  ).trim();

if (values.remove) {
  aws("cloudformation", "delete-stack", "--stack-name", stack);
  aws("cloudformation", "wait", "stack-delete-complete", "--stack-name", stack);
  console.log("The relay is gone. Mail that was tracked through it can no longer report back.");
  process.exit(0);
}

const envFile = join(import.meta.dirname, "../../.env");
const settings = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
const read = (name) => settings.match(new RegExp(`^${name}=(.+)$`, "m"))?.[1]?.trim();
// Links in mail that was sent before are signed with it, so an existing one is kept.
const secret = read("TRACKING_SECRET") ?? randomBytes(32).toString("base64url");

const ref = (Ref) => ({ Ref });
const arn = (name) => ({ "Fn::GetAtt": [name, "Arn"] });
const permission = (extra) => ({
  Type: "AWS::Lambda::Permission",
  Properties: { FunctionName: ref("Relay"), Principal: "*", ...extra },
});
const template = {
  Description:
    "Hithere Mail: counts opens and clicks of tracked mail. Holds random codes and times only.",
  Parameters: { Secret: { Type: "String", NoEcho: true, MinLength: 32 } },
  Resources: {
    Hits: {
      Type: "AWS::DynamoDB::Table",
      Properties: {
        BillingMode: "PAY_PER_REQUEST",
        AttributeDefinitions: [
          { AttributeName: "kind", AttributeType: "S" },
          { AttributeName: "id", AttributeType: "S" },
        ],
        KeySchema: [
          { AttributeName: "kind", KeyType: "HASH" },
          { AttributeName: "id", KeyType: "RANGE" },
        ],
        TimeToLiveSpecification: { AttributeName: "gone", Enabled: true },
      },
    },
    Logs: {
      Type: "AWS::Logs::LogGroup",
      Properties: { LogGroupName: `/aws/lambda/${stack}`, RetentionInDays: 7 },
    },
    Role: {
      Type: "AWS::IAM::Role",
      Properties: {
        AssumeRolePolicyDocument: {
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Principal: { Service: "lambda.amazonaws.com" },
              Action: "sts:AssumeRole",
            },
          ],
        },
        Policies: [
          {
            PolicyName: "relay",
            PolicyDocument: {
              Version: "2012-10-17",
              Statement: [
                {
                  Effect: "Allow",
                  Action: ["dynamodb:PutItem", "dynamodb:Query"],
                  Resource: arn("Hits"),
                },
                {
                  Effect: "Allow",
                  Action: ["logs:CreateLogStream", "logs:PutLogEvents"],
                  Resource: arn("Logs"),
                },
              ],
            },
          },
        ],
      },
    },
    Relay: {
      Type: "AWS::Lambda::Function",
      DependsOn: "Logs",
      Properties: {
        FunctionName: stack,
        Runtime: "nodejs24.x",
        Architectures: ["arm64"],
        Handler: "index.handler",
        MemorySize: 256,
        Timeout: 10,
        Role: arn("Role"),
        Environment: { Variables: { RELAY_SECRET: ref("Secret"), RELAY_TABLE: ref("Hits") } },
        Code: { ZipFile: readFileSync(join(import.meta.dirname, "index.cjs"), "utf8") },
      },
    },
    Address: {
      Type: "AWS::Lambda::Url",
      Properties: { AuthType: "NONE", TargetFunctionArn: arn("Relay") },
    },
    // Anyone may ask for a picture or a link. Reading the hits needs the secret.
    MayAsk: permission({ Action: "lambda:InvokeFunctionUrl", FunctionUrlAuthType: "NONE" }),
    MayRun: permission({ Action: "lambda:InvokeFunction", InvokedViaFunctionUrl: true }),
  },
  Outputs: { Url: { Value: { "Fn::GetAtt": ["Address", "FunctionUrl"] } } },
};

const file = join(tmpdir(), `${stack}-${process.pid}.json`);
const secrets = `${file}.secret`;
try {
  writeFileSync(file, JSON.stringify(template));
  if (values.check) {
    aws("cloudformation", "validate-template", "--template-body", `file://${file}`);
    // Not every region has public addresses for functions.
    aws("cloudformation", "describe-type", "--type", "RESOURCE", "--type-name", "AWS::Lambda::Url");
    console.log(`AWS accepts it in ${region}. Nothing was created.`);
    process.exit(0);
  }
  // From a file, so it does not show up in the list of running programs.
  writeFileSync(secrets, JSON.stringify([`Secret=${secret}`]), { mode: 0o600 });
  aws(
    ...["cloudformation", "deploy", "--stack-name", stack, "--template-file", file],
    ...["--parameter-overrides", `file://${secrets}`],
    ...["--capabilities", "CAPABILITY_IAM", "--no-fail-on-empty-changeset"],
  );
} finally {
  rmSync(file, { force: true });
  rmSync(secrets, { force: true });
}
const url = aws(
  ...["cloudformation", "describe-stacks", "--stack-name", stack],
  ...["--query", "Stacks[0].Outputs[?OutputKey=='Url'].OutputValue", "--output", "text"],
);
const lines = settings.split("\n").filter((line) => !/^TRACKING_(URL|SECRET)=/.test(line));
while (lines.length && !lines.at(-1)) lines.pop();
writeFileSync(
  envFile,
  `${[...lines, `TRACKING_URL=${url}`, `TRACKING_SECRET=${secret}`].join("\n")}\n`,
  { mode: 0o600 },
);
console.log(
  `The relay is ready at ${url}\nIts address and secret are in .env. Restart Hithere Mail to use it.`,
);
