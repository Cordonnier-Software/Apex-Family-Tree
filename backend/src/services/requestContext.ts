import { AsyncLocalStorage } from 'async_hooks';
import type { Request, Response, NextFunction } from 'express';
import { parseTrustedProxies, resolveClientIp } from './proxyTrust.js';

/**
 * Who is behind the write currently being performed, and where from.
 *
 * Repositories are several calls below the route that triggered them and have
 * no access to `req`. Threading a user id down through every signature would
 * mean changing every caller of every repository method, so the context rides
 * alongside the call stack instead.
 */
export interface RequestContext {
  userId: string | null;
  ipAddress: string | null;
  /** Set while a bulk job runs, so per-row writes can be summarised instead of logged one by one. */
  bulkSource?: 'import' | 'merge' | 'scan';
  /** Set while derived rows are being rebuilt from a record already being audited. */
  inSync?: boolean;
}

const storage = new AsyncLocalStorage<RequestContext>();
const trustedProxies = parseTrustedProxies(process.env.TRUSTED_PROXIES);

export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

/** Runs `fn` with the given context. Used by the middleware and by bulk jobs. */
export function runWithContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

/**
 * Runs `fn` with a flag merged into the current context, restoring it after.
 *
 * Used to mark a region as derived work (`inSync`) or as part of a bulk job, so
 * the audit layer can stay quiet for writes that a single higher-level entry
 * already describes.
 */
export function runWithFlags<T>(flags: Partial<RequestContext>, fn: () => T): T {
  const current = storage.getStore();
  if (!current) return runWithContext({ userId: null, ipAddress: null, ...flags }, fn);
  return storage.run({ ...current, ...flags }, fn);
}

/**
 * The caller's address, as best it can be known.
 *
 * Behind a tunnel or reverse proxy the connection is always the proxy's, so
 * the visitor has to be read from a header. Headers are believed only from the
 * addresses in TRUSTED_PROXIES; see proxyTrust.ts. By default that includes the
 * home network, where somebody could still set one by hand. Treat a recorded
 * address as a hint, never as proof of who did something.
 *
 * Exported because the rate limiter buckets by the same value. If the two
 * disagreed about who a caller is, a limit could be charged to one party and
 * recorded against another.
 */
export function clientIp(req: Request): string | null {
  return resolveClientIp(req.socket.remoteAddress, {
    forwardedFor: req.get('x-forwarded-for'),
    cfConnectingIp: req.get('cf-connecting-ip'),
  }, trustedProxies);
}

/** Mounted after requireAuth, so req.user is populated. */
export function requestContextMiddleware(req: Request, _res: Response, next: NextFunction): void {
  runWithContext({ userId: req.user?.userId ?? null, ipAddress: clientIp(req) }, next);
}
