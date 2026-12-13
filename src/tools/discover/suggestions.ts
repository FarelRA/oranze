import {
  collectedJson,
  OranzeAPIError,
  oranzeCapture,
  oranzeCaptureAll,
  oranzeUrl,
} from '../../api/client.js';
import type { CollectedResponse } from '../../browser/capture.js';

const HINT_API = 'search/search_hint';

const TRENDING_API = 'search/search_suggestion?bundle=popsearch';

const SEARCH_BOX = 'input.shopee-searchbar-input__input';

export interface SearchHintResponse {
  error?: number | null;
  error_msg?: string;
  keywords?: Array<{ keyword?: string | null }> | null;
}

export interface TrendingResponse {
  error?: number | null;
  error_msg?: string;
  data?: { queries?: Array<{ text?: string | null }> | null } | null;
}

/** Distinct, non-blank phrases in Shopee's order. */
const phrases = (raw: Array<string | null | undefined>): string[] => [
  ...new Set(raw.map((s) => s?.trim()).filter((s): s is string => Boolean(s))),
];

export const hintKeywords = (r: SearchHintResponse): string[] =>
  phrases((r.keywords ?? []).map((k) => k.keyword));

export const trendingQueries = (r: TrendingResponse): string[] =>
  phrases((r.data?.queries ?? []).map((q) => q.text));

/** The search box fires search_hint per keystroke; this is the one for the whole query. */
export function hintFor(
  collected: CollectedResponse[],
  query: string,
): CollectedResponse | undefined {
  return collected.find(
    (c) => c.url.includes(HINT_API) && new URL(c.url).searchParams.get('keyword') === query,
  );
}

export function formatSuggestions(title: string, list: string[]): string {
  return [
    title,
    '',
    ...list.map((s, i) => `${i + 1}. ${s}`),
    '',
    '💡 Pass one to search_products.',
  ].join('\n');
}

export async function autocomplete(query: string): Promise<string[]> {
  // search_hint has no page of its own: it only fires while someone types into
  // the search box, so type the query there and keep the response for all of it.
  const hint = await oranzeCaptureAll(oranzeUrl('/'), {
    apiMatches: [HINT_API],
    interact: async (page, got) => {
      await page.waitForSelector(SEARCH_BOX, { timeout: 30000 });
      await page.focus(SEARCH_BOX);
      await page.keyboard.type(query, { delay: 120 });
      return collectedJson<SearchHintResponse>(got, (c) => !!hintFor([c], query), {
        timeoutMs: 15000,
        orThrow: new OranzeAPIError(`Shopee returned no suggestions for "${query}". Try again.`),
      });
    },
  });
  return hintKeywords(hint);
}

export async function trending(): Promise<string[]> {
  const data = await oranzeCapture<TrendingResponse>(oranzeUrl('/'), TRENDING_API);
  const list = trendingQueries(data);
  if (!list.length) throw new OranzeAPIError('Shopee returned no trending searches. Try again.');
  return list;
}

