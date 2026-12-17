import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { checkSecrets } from './secrets.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const good = { NODE_ENV: 'production', JWT_SECRET: 'j'.repeat(44), APP_SECRET: 'a'.repeat(44) };

describe('checkSecrets', () => {
  it('accepts long values of its own', () => {
    expect(checkSecrets(good)).toEqual({ errors: [], warnings: [] });
  });

  it.each(['JWT_SECRET', 'APP_SECRET'])('refuses production without %s', (name) => {
    for (const value of [undefined, '', '   ']) {
      expect(checkSecrets({ ...good, [name]: value }).errors).toEqual([`${name} is not set`]);
    }
  });

  it.each(['JWT_SECRET', 'APP_SECRET'])('refuses the built-in fallback as %s', (name) => {
    expect(checkSecrets({ ...good, [name]: 'dev-secret-change-me' }).errors).toHaveLength(1);
  });

  it('only warns about a short one, so an upgrade does not lock anybody out', () => {
    const { errors, warnings } = checkSecrets({ ...good, JWT_SECRET: 'q8Zr2LxP' });
    expect(errors).toEqual([]);
    expect(warnings).toHaveLength(1);
  });

  it('leaves development alone', () => {
    expect(checkSecrets({ NODE_ENV: 'development' })).toEqual({ errors: [], warnings: [] });
  });

  // Whoever adds an example value to a guide has published it.
  it.each([
    '.env.example',
    'README.md',
    'Docs/dockerhub-overview.md',
    'Docs/Guides/Configuration.md',
    'Docs/Guides/Deployment.md',
  ])('refuses every example value in %s', (file) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const examples = [...text.matchAll(/^(JWT_SECRET|APP_SECRET)=([\w-]+)/gm)];
    expect(examples.length).toBeGreaterThan(0);
    for (const [, name, value] of examples) {
      expect(checkSecrets({ ...good, [name]: value }).errors, value).toHaveLength(1);
    }
  });
});
