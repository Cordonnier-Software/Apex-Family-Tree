import { searchPublicTree, type PublicSearchResult, type PublicTreeIndex } from './index.js';

const PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

export interface PublicSearchPage {
  data: PublicSearchResult[];
  page: number;
  total_pages: number;
  total_count: number;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 100) : undefined;
}

function wholeNumber(value: unknown): number | undefined {
  return typeof value === 'string' && /^\d{1,6}$/.test(value.trim()) ? Number(value) : undefined;
}

/* Read from a query string, by the API and by the pages the server fills in.
   Numbered pages rather than the keyset cursors the rest of the API uses: the
   list is in memory, so a page costs nothing to reach, and a page number makes
   a link that can be shared and crawled. */
export function readPublicSearch(
  index: PublicTreeIndex,
  query: Record<string, unknown>,
): PublicSearchPage & { filtered: boolean } {
  const search = {
    surname: text(query.surname),
    given: text(query.given),
    place: text(query.place),
    bornFrom: wholeNumber(query.born_from),
    bornTo: wholeNumber(query.born_to),
  };
  const results = searchPublicTree(index, search);
  const limit = Math.min(Math.max(wholeNumber(query.limit) ?? PAGE_SIZE, 1), MAX_PAGE_SIZE);
  const page = Math.max(wholeNumber(query.page) ?? 1, 1);
  return {
    data: results.slice((page - 1) * limit, page * limit),
    page,
    total_pages: Math.ceil(results.length / limit),
    total_count: results.length,
    filtered: Object.values(search).some((value) => value !== undefined),
  };
}
