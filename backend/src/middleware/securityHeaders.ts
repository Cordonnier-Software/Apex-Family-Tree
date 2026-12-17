import crypto from 'crypto';
import helmet from 'helmet';

/** The inline scripts in a page: those with text of their own rather than a src. */
export function inlineScriptsIn(page: string): string[] {
  return [...page.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((match) => match[1]);
}

const hash = (script: string) => `'sha256-${crypto.createHash('sha256').update(script).digest('base64')}'`;

/**
 * Helmet, with a Content-Security-Policy that runs only the app's own files
 * and the inline scripts named here, by hash. Pass them as served: a script
 * that changes by one space no longer matches.
 */
export function securityHeaders(inlineScripts: string[]) {
  return helmet({
    contentSecurityPolicy: {
      // Spelled out in full: helmet's defaults add upgrade-insecure-requests,
      // which breaks every install reached over plain HTTP on a home network.
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", ...inlineScripts.map(hash)],
        scriptSrcAttr: ["'none'"],
        // The tree chart positions its cards with style attributes.
        styleSrc: ["'self'", "'unsafe-inline'"],
        // blob: is a photo being previewed before it is uploaded.
        imgSrc: ["'self'", 'data:', 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'self'"],
      },
    },
  });
}
