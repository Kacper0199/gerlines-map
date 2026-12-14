const SECRET_PARAMETER = /key|token|secret|passw|auth|signature|^sig$|credential/i;
const MIN_SECRET_LENGTH = 6;
const REDACTED = "redacted";

export function redactText(text: string, secrets: readonly string[]): string {
  return secrets
    .filter((secret) => secret.length >= MIN_SECRET_LENGTH)
    .reduce((result, secret) => result.replaceAll(secret, REDACTED), text);
}

/** A URL safe to store and log: no userinfo, no key-like query values, no configured secret anywhere. */
export function redactUrl(value: string, secrets: readonly string[], base?: string): string {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return "invalid-url";
  }
  url.username = "";
  url.password = "";
  for (const name of [...url.searchParams.keys()]) {
    if (SECRET_PARAMETER.test(name)) {
      url.searchParams.set(name, REDACTED);
    }
  }
  return redactText(url.toString(), secrets);
}
