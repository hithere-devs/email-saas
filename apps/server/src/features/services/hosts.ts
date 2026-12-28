import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isSafeIpAddress } from "guarded-fetch";
import { isProduction } from "../../env";

/** Something the person can put right. The message is shown to them. */
export class ServiceProblem extends Error {}

const PORTS = [143, 993, 465, 587, 2525];

/**
 * Finds the address of a mail server and refuses private networks. The connection then goes to this
 * very address, so a DNS answer that changes a moment later leads nowhere. The certificate is still
 * checked against the name.
 */
export async function pin(host: string, port: number) {
  const name = host.trim().toLowerCase().replace(/\.$/, "");
  // Only for tests on this machine, and never on a server others can use.
  if (!isProduction && process.env.MAIL_TEST_HOST && name === process.env.MAIL_TEST_HOST)
    return { address: name, name, trusted: true };
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(name) || !name.includes(".") || isIP(name))
    throw new ServiceProblem(`"${host}" is not the name of a mail server.`);
  if (!PORTS.includes(port) && port < 1024)
    throw new ServiceProblem(`Port ${port} is not used for mail.`);
  const found = await lookup(name, { all: true }).catch(() => []);
  if (!found.length)
    throw new ServiceProblem(`There is no server called ${name}. Check the spelling.`);
  // One private answer among public ones is a trick, so all of them have to be fine.
  if (!found.every((a) => isSafeIpAddress(a.address)))
    throw new ServiceProblem(`${name} leads to a private network, so it can't be used here.`);
  const best = found.find((a) => a.family === 4) ?? found[0];
  return { address: best?.address as string, name, trusted: false };
}
export type Pinned = Awaited<ReturnType<typeof pin>>;
