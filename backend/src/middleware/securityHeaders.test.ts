import { describe, expect, it } from 'vitest';
import crypto from 'crypto';
import express from 'express';
import request from 'supertest';
import { html } from '../utils/html.js';
import { PREFILL_SCRIPT, fillTemplate } from '../services/publicTree/pages.js';
import { inlineScriptsIn, securityHeaders } from './securityHeaders.js';

const PAGE = `<!doctype html><html><head><title>AFT</title>
<script>
  applyTheme('dark');
</script>
<script type="module" crossorigin src="/assets/index.js"></script></head>
<body><div id="root"></div></body></html>`;

const policyFor = async (scripts: string[]) => {
  const app = express().use(securityHeaders(scripts)).get('/', (_req, res) => { res.send('ok'); });
  return (await request(app).get('/')).headers['content-security-policy'];
};
const hashOf = (script: string) => `'sha256-${crypto.createHash('sha256').update(script).digest('base64')}'`;

describe('securityHeaders', () => {
  it('finds inline scripts and leaves out files', () => {
    expect(inlineScriptsIn(PAGE)).toEqual(["\n  applyTheme('dark');\n"]);
  });

  it('allows every inline script on a filled-in public page', async () => {
    const page = fillTemplate(PAGE, { title: 'T', years: 100 }, {
      title: '<script>alert(1)</script>', description: 'd', path: '/public', body: html`<p>hi</p>`,
    }, null);
    const served = inlineScriptsIn(page);
    expect(served).toHaveLength(2);

    const policy = await policyFor([PREFILL_SCRIPT, ...inlineScriptsIn(PAGE)]);
    for (const script of served) expect(policy).toContain(hashOf(script));
  });

  it('does not allow inline scripts in general, or break plain HTTP', async () => {
    const policy = await policyFor([]);
    expect(policy).toContain("script-src 'self';");
    expect(policy).not.toMatch(/script-src[^;]*unsafe/);
    expect(policy).not.toContain('upgrade-insecure-requests');
  });
});
