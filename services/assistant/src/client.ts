import { clientAddress, limiterKey, readTrustedProxies } from "@gerlines/api/client-address";

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * Who asked, for the limits, by the same rule as the API: the socket peer, unless the peer is a
 * trusted proxy (`ASSISTANT_TRUSTED_PROXIES`, a comma list of addresses and subnets), then the
 * rightmost hop of `X-Forwarded-For` that is not itself trusted, since hops left of it can be
 * forged; behind a Cloudflare edge (`ASSISTANT_CLOUDFLARE_RANGES`) the address it names. An IPv4
 * address counts whole, an IPv6 address by its /64.
 */
export function clientResolver(env: Environment) {
  const trusted = readTrustedProxies({
    API_TRUSTED_PROXIES: env.ASSISTANT_TRUSTED_PROXIES,
    API_CLOUDFLARE_RANGES: env.ASSISTANT_CLOUDFLARE_RANGES,
  });
  return (peer: string | undefined, headers: Headers): string => {
    if (!peer) return "unknown";
    const address = clientAddress(
      peer,
      {
        forwardedFor: headers.get("x-forwarded-for") ?? undefined,
        cfConnectingIp: headers.get("cf-connecting-ip") ?? undefined,
      },
      trusted,
    );
    return limiterKey(address);
  };
}

/**
 * Whether a browser on another site sent the request. A browser states it in `Sec-Fetch-Site`;
 * without that header an `Origin` must be the service's own host or one of the allowed origins.
 * A request with neither header comes from no browser page and is no cross-site request.
 */
export function fromAnotherSite(headers: Headers, allowedOrigins: readonly string[]): boolean {
  const site = headers.get("sec-fetch-site");
  if (site === "cross-site") return true;
  const origin = headers.get("origin");
  if (origin === null || allowedOrigins.includes(origin)) return false;
  if (site === "same-origin") return false;
  const host = headers.get("x-forwarded-host") ?? headers.get("host");
  try {
    return new URL(origin).host !== host;
  } catch {
    return true;
  }
}
