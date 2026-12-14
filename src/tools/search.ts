import { z } from 'zod';
import { oranzeCapture, oranzeUrl } from '../api/client.js';
import type { SearchItemsResponse } from '../api/types/search.js';
import { cached } from '../utils/cache.js';
import { asNumber } from '../utils/format.js';
import { flattenSearchItems } from './search/cards.js';
import { buildSearchPath, formatResultList, resultData, searchShape } from './search/format.js';
import { defineTool, limitArg, READ_ONLY } from './shared.js';


export function registerSearchTools(): void {
  defineTool(
    'search_products',
    {
      description:
        'Search Shopee products by keyword. Filter by price range, minimum rating, seller location or Shopee Mall, ' +
        "sort, and page through the results. Returns each product's name, price, voucher price when Shopee shows one, " +
        'rating, units sold, seller location, shop and item IDs, and URL, plus total count and paging in the header. ' +
        'Prices are the lowest variant price (a range when variants differ). Shopee blocks anonymous searches, so this ' +
        'needs a signed-in session; sign in with `oranze login` in a terminal if told you are signed out. ' +
        'Use the returned shopId/itemId with get_product_detail, get_product_variants, or get_product_reviews.',
      inputSchema: {
        query: z.string().min(1).describe('The search query, e.g. "laptop gaming", "sepatu nike"'),
        page: z.number().int().min(1).default(1).describe('Page number (default: 1)'),
        limit: limitArg(20,  'results to show from the page'),
        sort: z
          .enum(['relevance', 'newest', 'top_sales', 'price_low', 'price_high'])
          .default('relevance')
          .describe('Sort order (default: relevance)'),
        minPrice: z
          .number()
          .min(0)
          .optional()
          .describe('Minimum price in whole currency units, e.g. 200000 for Rp200.000'),
        maxPrice: z.number().min(0).optional().describe('Maximum price in whole currency units'),
        minRating: z
          .number()
          .int()
          .min(1)
          .max(5)
          .optional()
          .describe('Only products rated at least this many stars (1-5)'),
        location: z
          .string()
          .optional()
          .describe('Seller location as Shopee names it, e.g. "DKI Jakarta", "Jawa Barat"'),
        officialMallOnly: z
          .boolean()
          .optional()
          .describe('Only products from Shopee Mall (official) shops'),
      },
      outputSchema: searchShape,
      annotations: READ_ONLY,
    },
    ({ query, page, limit, sort, ...filters }) =>
      cached(['search', query, page, limit, sort, JSON.stringify(filters)], async () => {
        const runSearch = async (q: string, f: typeof filters) =>
          oranzeCapture<SearchItemsResponse>(oranzeUrl(buildSearchPath(q, page, sort, f)), 'search/search_items');
        const notes: string[] = [];
        let data = await runSearch(query, filters);
        let items = flattenSearchItems(data.items);
        const filtered = Object.values(filters).some((v) => v !== undefined);
        if (items.length === 0 && filtered) {
          notes.push('No products matched those filters; retrying without them.');
          data = await runSearch(query, {} as typeof filters);
          items = flattenSearchItems(data.items);
        }
        let effectiveQuery = query;
        if (items.length === 0) {
          const words = query.trim().split(/\s+/);
          if (words.length > 1) {
            effectiveQuery = words.slice(0, -1).join(' ');
            notes.push(`Still no products; broadening the query to "${effectiveQuery}".`);
            data = await runSearch(effectiveQuery, {} as typeof filters);
            items = flattenSearchItems(data.items);
          }
        }
        const totalCount = asNumber(data.total_count) ?? 0;
        const noteText = notes.length ? `${notes.join('\n')}\n\n` : '';
        return {
          text: items.length
            ? noteText +
              formatResultList(items, {
                title: `🛒 Search Results for "${effectiveQuery}"`,
                page,
                limit,
                totalCount,
                nomore: data.nomore,
              })
            : `${noteText}No products found for "${query}"` +
              (filtered
                ? ' with these filters. Try loosening them.'
                : '. Try a different keyword.'),
          data: {
            totalCount,
            page,
            hasMore: !data.nomore,
            results: items.slice(0, limit).map(resultData),
          },
        };
      }),
  );
}
