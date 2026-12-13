import { OranzeAPIError, oranzeCapture, oranzeCaptureAll, oranzeUrl } from '../../api/client.js';
import type { SearchItem, SearchItemsResponse, SearchResult } from '../../api/types/search.js';
import type { CollectedResponse } from '../../browser/capture.js';
import { cached } from '../../utils/cache.js';
import { ToolError } from '../../utils/errors.js';
import { formatCount } from '../../utils/format.js';
import { flattenSearchItems } from '../search/cards.js';
import { formatResults, resultData, SORT_MAP } from '../search/format.js';

const TREE_API = 'pages/get_category_tree';

export const FEED_API = 'recommend/recommend_v2';

interface CategoryNode {
  catid: number;
  display_name: string;
  children?: CategoryNode[] | null;
}

export interface CategoryTreeResponse {
  error?: number | null;
  error_msg?: string;
  data?: { category_list?: CategoryNode[] | null } | null;
}

export interface RecommendResponse {
  error?: number | null;
  error_msg?: string;
  data?: { total?: number | null; units?: Array<{ item?: SearchItem | null }> | null } | null;
}

export const recommendItems = (r: RecommendResponse): SearchResult[] =>
  flattenSearchItems((r.data?.units ?? []).flatMap((u) => (u.item ? [u.item] : [])));

export function findCategory(nodes: CategoryNode[], catid: number): CategoryNode | undefined {
  for (const n of nodes) {
    if (n.catid === catid) return n;
    const hit = findCategory(n.children ?? [], catid);
    if (hit) return hit;
  }
  return undefined;
}

/** The category page path, e.g. /Komputer-Aksesoris-cat.11044364. */
export function categoryPath(c: CategoryNode): string {
  const slug = c.display_name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
  return `/${slug || 'category'}-cat.${c.catid}`;
}

const ID_NOTE =
  'These are storefront category IDs for browse_category. The category IDs inside product data are a different numbering.';

export const categorySummary = (n: CategoryNode) => ({
  id: String(n.catid),
  name: n.display_name,
  subcategoryCount: n.children?.length ?? 0,
});

export function formatCategories(nodes: CategoryNode[], parent?: CategoryNode): string {
  const lines = [
    parent
      ? `🗂 **${parent.display_name}** (\`${parent.catid}\`): ${nodes.length} subcategories`
      : `🗂 **Shopee categories** (${nodes.length})`,
    '',
    ...nodes.map((n, i) => {
      const subs = n.children?.length;
      return `${i + 1}. ${n.display_name} | 🆔 \`${n.catid}\`${subs ? ` | ${subs} subcategories` : ''}`;
    }),
    '',
    parent
      ? '💡 Pass an ID to browse_category to list its products.'
      : '💡 Pass an ID to get_categories for its subcategories, or to browse_category for its products.',
    ID_NOTE,
  ];
  return lines.join('\n');
}

/** The category tree changes rarely and both category tools need it, so it is kept an hour. */
export const fetchCategoryTree = (): Promise<CategoryNode[]> =>
  cached(
    ['category-tree'],
    async () => {
      const data = await oranzeCapture<CategoryTreeResponse>(oranzeUrl('/'), TREE_API);
      const tree = data.data?.category_list ?? [];
      if (!tree.length) throw new OranzeAPIError('Shopee returned an empty category tree.');
      return tree;
    },
    60 * 60 * 1000,
  );

export async function requireCategory(catid: string): Promise<CategoryNode> {
  const node = findCategory(await fetchCategoryTree(), Number(catid));
  if (!node) {
    throw new ToolError(
      `${catid} is not a Shopee storefront category. Call get_categories for valid IDs; the category IDs inside product data use a different numbering.`,
    );
  }
  return node;
}

export function formatCategoryListing(
  category: CategoryNode,
  items: SearchResult[],
  total: number,
  sortLabel: string,
  opts?: { page?: number; limit?: number },
): string {
  const page = opts?.page ?? 1;
  const lines = [
    `🗂 **${category.display_name}** (\`${category.catid}\`), ${sortLabel}`,
    `📊 ${formatCount(total)} products | showing ${items.length}${page > 1 ? ` | Page ${page}` : ''}`,
    '',
    formatResults(items),
  ];
  if (opts?.limit && items.length === opts.limit && page * opts.limit < total) {
    lines.push('', `📄 Use page=${page + 1} for more.`);
  }
  return lines.join('\n');
}

const dedupeResults = (items: SearchResult[]): SearchResult[] => [
  ...new Map(items.map((r) => [`${r.shopid}/${r.itemid}`, r])).values(),
];

type CategorySort = 'recommended' | 'top_sales' | 'newest' | 'price_low' | 'price_high';

export async function browseCategory(catid: string, sort: CategorySort, limit: number, page: number) {
  const category = await requireCategory(catid);
  const path = categoryPath(category);
  const dataOf = (total: number, items: SearchResult[]) => ({
    category: { id: String(category.catid), name: category.display_name },
    sort,
    page,
    total,
    results: items.map(resultData),
  });
  const isFeed = (c: CollectedResponse): boolean =>
    c.url.includes(FEED_API) &&
    c.postData.includes('"bundle":"category_landing_page"') &&
    c.postData.includes(`"catid":${catid}`);
  const feedItems = (c: CollectedResponse[]): SearchResult[] =>
    dedupeResults(c.filter(isFeed).flatMap((x) => recommendItems(x.json as RecommendResponse)));

  if (sort === 'recommended') {
    // The default view is Shopee's recommendation feed for the category. It
    // loads in batches as the page scrolls, so paging collects enough batches
    // first, then slices this page out of the de-duplicated feed.
    const wanted = page * limit;
    const feeds = await oranzeCaptureAll(oranzeUrl(path), {
      apiMatches: [FEED_API],
      until: {
        done: (c) => feedItems(c).length >= wanted,
        timeoutMs: Math.min(60000, 25000 + wanted * 400),
        scrollPx: 900,
      },
      interact: async (_page, got) =>
        got.filter(isFeed).map((c) => c.json as RecommendResponse),
    });
    if (!feeds.length) {
      throw new OranzeAPIError('The category page did not load its products. Try again.');
    }
    const all = dedupeResults(feeds.flatMap(recommendItems));
    const items = all.slice((page - 1) * limit, page * limit);
    const total = feeds[0]?.data?.total ?? all.length;
    if (!items.length) {
      return { text: `No products listed in ${category.display_name}.`, data: dataOf(total, []) };
    }
    return {
      text: formatCategoryListing(category, items, total, 'recommended', { page, limit }),
      data: dataOf(total, items),
    };
  }

  // Sorting is expected to switch the page to search_items, the keyword-search
  // API, which takes the same sortBy/order params. Not yet confirmed live.
  const { sortBy, order } = SORT_MAP[sort];
  const qs = new URLSearchParams({
    sortBy,
    ...(order ? { order } : {}),
    page: String(page - 1),
  });
  const data = await oranzeCapture<SearchItemsResponse>(
    oranzeUrl(`${path}?${qs.toString()}`),
    'search/search_items',
  );
  const items = flattenSearchItems(data.items).slice(0, limit);
  const total = data.total_count ?? items.length;
  if (!items.length) {
    return { text: `No products listed in ${category.display_name}.`, data: dataOf(total, []) };
  }
  return {
    text: formatCategoryListing(category, items, total, `sorted by ${sort.replace('_', ' ')}`, {
      page,
      limit,
    }),
    data: dataOf(total, items),
  };
}

