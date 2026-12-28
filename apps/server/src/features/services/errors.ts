import { ServiceProblem } from "./hosts";

type Known = Error & {
  code?: string;
  authenticationFailed?: boolean;
  serverResponseCode?: string;
  responseText?: string;
  response?: string;
  responseCode?: number;
};

/** Whether a mail server refused the name and password, and did not just have a bad moment. */
export const refusedLogin = (error: unknown) => {
  const { authenticationFailed, code, responseCode } = error as Known;
  return Boolean(authenticationFailed) || code === "EAUTH" || responseCode === 535;
};

/** What mail servers and connections say, in plain words. Never holds a password. */
export function mailError(error: unknown, name: string): Error {
  if (error instanceof ServiceProblem) return error;
  const known = error as Known;
  const text = `${known.responseText ?? ""} ${known.response ?? ""} ${known.message ?? ""}`;
  if (refusedLogin(error)) {
    if (/app(lication)?[- ]?(specific)?[- ]?password|5\.7\.9/i.test(text))
      return new ServiceProblem(`${name} wants an app password, not your usual one.`);
    if (/disabled|not enabled|turn(ed)? on|activate/i.test(text))
      return new ServiceProblem(
        `${name} does not let other mail apps in yet. Turn on IMAP in its settings first.`,
      );
    return new ServiceProblem(`${name} refused the address or password.`);
  }
  if (/too many|connection limit|rate|temporar|try again|\[UNAVAILABLE\]|\[INUSE\]/i.test(text))
    return new ServiceProblem(`${name} is busy right now. Try again in a few minutes.`);
  if (/certificate|self.signed|ERR_TLS|altname|CERT_/i.test(`${known.code} ${text}`))
    return new ServiceProblem(`${name} could not prove who it is, so nothing was sent to it.`);
  if (/STARTTLS|ssl|wrong version|EPROTO/i.test(`${known.code} ${text}`))
    return new ServiceProblem(
      `The connection to ${name} can't be encrypted this way. Try the other kind of encryption, or another port.`,
    );
  if (/size|too large|552|5\.3\.4/i.test(text) && known.responseCode)
    return new ServiceProblem(`This message is too large for ${name}.`);
  if (
    /ECONN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|TIMEOUT|NoConnection|ClosedAfter|ESOCKET|ECONNECTION|EDNS/i.test(
      `${known.code}`,
    )
  )
    return new ServiceProblem(`${name} does not answer. Check the server name and the port.`);
  return error instanceof Error ? error : new Error(String(error));
}
