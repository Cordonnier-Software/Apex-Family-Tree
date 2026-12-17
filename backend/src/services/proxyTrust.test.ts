import { describe, expect, it } from 'vitest';
import { parseTrustedProxies, resolveClientIp } from './proxyTrust.js';

const defaults = parseTrustedProxies(undefined);
const TUNNEL = '::ffff:172.18.0.5';
const VISITOR = '203.0.113.7';
const FAKE = '198.51.100.99';

describe('resolveClientIp', () => {
  it('reads the visitor from a tunnel or proxy on a private network', () => {
    expect(resolveClientIp(TUNNEL, { forwardedFor: VISITOR, cfConnectingIp: VISITOR }, defaults)).toBe(VISITOR);
    expect(resolveClientIp(TUNNEL, { cfConnectingIp: VISITOR }, defaults)).toBe(VISITOR);
    expect(resolveClientIp('127.0.0.1', { forwardedFor: '2001:db8::7' }, defaults)).toBe('2001:db8::7');
  });

  it('ignores both headers from somebody who reached the server directly', () => {
    expect(resolveClientIp(VISITOR, { forwardedFor: FAKE, cfConnectingIp: FAKE }, defaults)).toBe(VISITOR);
  });

  // nginx's $proxy_add_x_forwarded_for, as our own guide sets it up.
  it('does not believe what a visitor put in front of the proxy\'s own entry', () => {
    expect(resolveClientIp(TUNNEL, { forwardedFor: `${FAKE}, ${VISITOR}` }, defaults)).toBe(VISITOR);
    expect(resolveClientIp(TUNNEL, { forwardedFor: VISITOR, cfConnectingIp: FAKE }, defaults)).toBe(VISITOR);
  });

  it('looks past a chain of trusted proxies', () => {
    expect(resolveClientIp(TUNNEL, { forwardedFor: `${FAKE}, ${VISITOR}, 10.0.0.2` }, defaults)).toBe(VISITOR);
  });

  it('falls back to the nearest known address when a header is nonsense', () => {
    expect(resolveClientIp(TUNNEL, { forwardedFor: 'unknown' }, defaults)).toBe('172.18.0.5');
    expect(resolveClientIp(TUNNEL, { cfConnectingIp: `${FAKE}, ${VISITOR}` }, defaults)).toBe('172.18.0.5');
    expect(resolveClientIp(undefined, { cfConnectingIp: FAKE }, defaults)).toBeNull();
  });
});

describe('parseTrustedProxies', () => {
  it('replaces the defaults', () => {
    const only = parseTrustedProxies('172.18.0.0/16, 2001:db8::1');
    expect(resolveClientIp('192.168.1.20', { cfConnectingIp: FAKE }, only)).toBe('192.168.1.20');
    expect(resolveClientIp(TUNNEL, { cfConnectingIp: VISITOR }, only)).toBe(VISITOR);
    expect(resolveClientIp('2001:db8::1', { cfConnectingIp: VISITOR }, only)).toBe(VISITOR);
  });

  it('can trust nobody, and treats an empty value as unset', () => {
    expect(resolveClientIp('127.0.0.1', { cfConnectingIp: FAKE }, parseTrustedProxies('none'))).toBe('127.0.0.1');
    expect(resolveClientIp('127.0.0.1', { cfConnectingIp: VISITOR }, parseTrustedProxies(' '))).toBe(VISITOR);
  });

  it.each(['cloudflared', '10.0.0.0/33', '10.0.0.0/x', '10.0.0.0/', '10.0.0.0/8/8'])('refuses %s', (value) => {
    expect(() => parseTrustedProxies(value)).toThrow(/TRUSTED_PROXIES/);
  });
});
