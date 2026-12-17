import { BlockList, isIP } from 'net';

/**
 * Loopback and private networks: where a tunnel or reverse proxy on the same
 * machine or the same Docker network connects from. Never an address on the
 * internet, so somebody who reaches a published port directly cannot choose
 * the address they are counted under.
 */
const DEFAULT_TRUSTED = [
  '127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16',
  '::1/128', 'fc00::/7', 'fe80::/10',
];

/** A plain address, with IPv4-mapped IPv6 unwrapped; null when it is not one. */
function normalize(value: string | undefined): string | null {
  const address = value?.trim().replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');
  return address && isIP(address) ? address : null;
}

const family = (address: string) => (isIP(address) === 6 ? 'ipv6' : 'ipv4');

/**
 * Reads TRUSTED_PROXIES: addresses and CIDR ranges, separated by commas.
 * Unset means loopback and private networks; "none" trusts nobody.
 */
export function parseTrustedProxies(value: string | undefined): BlockList {
  const text = value?.trim();
  const entries = !text ? DEFAULT_TRUSTED
    : text === 'none' ? []
      : text.split(',').map((entry) => entry.trim()).filter(Boolean);

  const list = new BlockList();
  for (const entry of entries) {
    const [base, prefix, ...rest] = entry.split('/');
    const address = normalize(base);
    const bits = address && family(address) === 'ipv6' ? 128 : 32;
    const length = prefix === undefined ? bits : /^\d+$/.test(prefix) ? Number(prefix) : NaN;
    if (!address || rest.length > 0 || !(length <= bits)) {
      throw new Error(`TRUSTED_PROXIES has an entry that is not an address or CIDR range: "${entry}"`);
    }
    list.addSubnet(address, length, family(address));
  }
  return list;
}

/**
 * Who a request came from.
 *
 * Forwarding headers count only when the connection itself comes from a
 * trusted proxy. X-Forwarded-For is then read from the right, because each
 * proxy appends the address it saw: the first untrusted address from that end
 * was written by a proxy, and anything left of it by the visitor.
 *
 * CF-Connecting-IP comes last. Cloudflare overwrites it, but any other proxy
 * passes on whatever the visitor sent.
 */
export function resolveClientIp(
  peer: string | undefined,
  headers: { forwardedFor?: string; cfConnectingIp?: string },
  trusted: BlockList,
): string | null {
  let hop = normalize(peer);
  if (!hop || !trusted.check(hop, family(hop))) return hop;

  for (const entry of (headers.forwardedFor ?? '').split(',').reverse()) {
    if (!entry.trim()) continue;
    const address = normalize(entry);
    if (!address) return hop;
    if (!trusted.check(address, family(address))) return address;
    hop = address;
  }
  return normalize(headers.cfConnectingIp) ?? hop;
}
