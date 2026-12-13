import { collectedJson, OranzeAPIError, oranzeCaptureAll, oranzeUrl } from '../../api/client.js';
import type { PdpResponse } from '../../api/types/product.js';
import type { SearchResult } from '../../api/types/search.js';
import type { CollectedResponse } from '../../browser/capture.js';
import { formatResults, resultData } from '../search/format.js';
import type { ProductIds } from '../shared.js';
import { FEED_API, recommendItems } from './categories.js';
import type { RecommendResponse } from './categories.js';

/** The product page's recommendation feeds, which it fetches as they scroll into view. */
const PDP_FEEDS = {
  similar: { api: 'recommend/pdp_recommend', bundle: '', title: 'Similar products' },
  same_shop: {
    api: FEED_API,
    bundle: '"bundle":"product_detail_page_ftss"',
    title: 'More from the same shop',
  },
} as const;

type RecommendationKind = keyof typeof PDP_FEEDS;

export function pdpFeed(
  collected: CollectedResponse[],
  kind: RecommendationKind,
  itemId: string,
): CollectedResponse | undefined {
  const { api, bundle } = PDP_FEEDS[kind];
  return collected.find(
    (c) =>
      c.url.includes(api) &&
      c.postData.includes(bundle) &&
      c.postData.includes(`"itemid":${itemId}`),
  );
}

export function formatRecommendations(
  kind: RecommendationKind,
  ids: ProductIds,
  title: string | undefined,
  items: SearchResult[],
): string {
  return [
    `🧭 **${PDP_FEEDS[kind].title}** for ${title ? `"${title}"` : `item \`${ids.itemId}\``}`,
    `📊 Showing ${items.length}`,
    '',
    formatResults(items),
  ].join('\n');
}

export async function recommendations(ids: ProductIds, kind: RecommendationKind, limit: number) {
  const { api } = PDP_FEEDS[kind];
  const isFeed = (c: CollectedResponse): boolean => !!pdpFeed([c], kind, ids.itemId);
  const { feed, title } = await oranzeCaptureAll(
    oranzeUrl(`/product/${ids.shopId}/${ids.itemId}`),
    {
      apiMatches: ['pdp/get_pc', api],
      // Scrolled faster, the page skips past the lazy feed and stops at the footer.
      until: { done: (c) => c.some(isFeed), timeoutMs: 45000, scrollPx: 1200, intervalMs: 1500 },
      interact: async (_page, got) => ({
        feed: await collectedJson<RecommendResponse>(got, isFeed, {
          orThrow: new OranzeAPIError(
            'The product page did not load its recommendations. Check the IDs, or try again.',
          ),
        }),
        title: (got.find((c) => c.url.includes('pdp/get_pc'))?.json as PdpResponse | undefined)
          ?.data?.item?.title,
      }),
    },
  );
  const items = recommendItems(feed)
    .filter((r) => String(r.itemid) !== ids.itemId)
    .slice(0, limit);
  const data = {
    kind,
    sourceShopId: ids.shopId,
    sourceItemId: ids.itemId,
    sourceTitle: title ?? null,
    results: items.map(resultData),
  };
  if (!items.length) {
    return {
      text: `Shopee shows no ${PDP_FEEDS[kind].title.toLowerCase()} for this product.`,
      data,
    };
  }
  return { text: formatRecommendations(kind, ids, title, items), data };
}
