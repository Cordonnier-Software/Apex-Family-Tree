/**
 * Every value the docs, the compose files or the code have ever offered as a
 * stand-in. All of them are public, so a server signing tokens with one will
 * accept an admin token made by anybody who has read the repository.
 */
const PLACEHOLDERS = new Set([
  'dev-secret-change-me',
  'change-me-to-a-random-secret',
  'change-me-to-another-random-secret',
  'change-me-to-a-random-32-char-string',
  'change-me-to-another-random-32-char-string',
  'your-random-secret-here',
  'another-random-secret-here',
  'your-random-secret-here-at-least-32-characters',
  'another-random-secret-here-at-least-32-characters',
]);

const MIN_LENGTH = 32;

export interface SecretCheck {
  /** Reasons not to start. */
  errors: string[];
  /** Worth saying, but not worth locking an existing install out over. */
  warnings: string[];
}

/** Checks JWT_SECRET and APP_SECRET. Outside production anything goes. */
export function checkSecrets(env: NodeJS.ProcessEnv): SecretCheck {
  const result: SecretCheck = { errors: [], warnings: [] };
  if (env.NODE_ENV !== 'production') return result;

  for (const name of ['JWT_SECRET', 'APP_SECRET']) {
    const value = env[name]?.trim() ?? '';
    if (!value) {
      result.errors.push(`${name} is not set`);
    } else if (PLACEHOLDERS.has(value)) {
      result.errors.push(`${name} is still a placeholder from the documentation`);
    } else if (value.length < MIN_LENGTH) {
      result.warnings.push(`${name} is shorter than ${MIN_LENGTH} characters`);
    }
  }
  return result;
}
