import { escapeHtml } from '../services/email.js';

/** Markup that is already safe to send. Made only by the `html` tag below. */
export class Html {
  constructor(readonly markup: string) {}
  toString(): string { return this.markup; }
}

type Part = string | number | Html | null | undefined | false | Part[];

function render(part: Part): string {
  if (part === null || part === undefined || part === false) return '';
  if (Array.isArray(part)) return part.map(render).join('');
  return part instanceof Html ? part.markup : escapeHtml(String(part));
}

/**
 * Builds markup with every value escaped, so a name can never add a tag.
 * Lists are joined; null, undefined and false leave nothing.
 */
export function html(strings: TemplateStringsArray, ...values: Part[]): Html {
  return new Html(strings.reduce((out, text, index) => out + render(values[index - 1]) + text));
}
