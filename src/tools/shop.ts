import { z } from 'zod';
import { oranzeCapture, oranzeUrl } from '../api/client.js';
import type { SearchItemsResponse } from '../api/types/search.js';
import type { SearchUserResponse, ShopBaseResponse } from '../api/types/shop.js';
import { BASE_URL } from '../browser/config.js';
import { cached } from '../utils/cache.js';
import { ToolError } from '../utils/errors.js';
import { formatCount } from '../utils/format.js';
import { flattenSearchItems } from './search/cards.js';
import { buildSearchPath, formatResultList, resultData, searchShape } from './search/format.js';
import { defineTool, fuzzyMatch, limitArg, numericId, READ_ONLY } from './shared.js';
import { formatShop, formatShopResult } from './shop/format.js';


export function registerShopTools(): void {
  defineTool(
    'search_shops',
    {
      description:
        "Search Shopee shops (sellers) by name or keyword. Returns each shop's name, username, Shopee Mall and Star+ " +
        'badges, rating, follower and product counts, chat response rate, location, and shop ID. ' +
        'Follow up with get_shop_info or get_shop_products. Needs a signed-in session.',
      inputSchema: {
        query: z.string().min(1).describe('Shop name or keyword, e.g. "logitech"'),
        limit: limitArg(10,  'shops'),
      },
      outputSchema: {
        query: z.string(),
        total: z.number(),
        shops: z.array(
          z.object({
            shopId: z.string(),
            username: z.string().nullable(),
            name: z.string(),
            badges: z.array(z.string()),
            rating: z.number().nullable(),
            followerCount: z.number().nullable(),
            productCount: z.number().nullable(),
            responseRate: z.number().nullable(),
            responseTimeSeconds: z.number().nullable(),
            location: z.string().nullable(),
            url: z.string(),
          }),
        ),
      },
      annotations: READ_ONLY,
    },
    ({ query, limit }) =>
      cached(['shop-search', query, limit], async () => {
        // The shop tab of search. The product results page also calls this API,
        // but only for the single shop it features above the products.
        const data = await oranzeCapture<SearchUserResponse>(
          oranzeUrl(`/search_user?${new URLSearchParams({ keyword: query }).toString()}`),
          'search/search_user',
        ).catch(() => undefined);
        const shops = (data?.data?.users ?? []).slice(0, limit);
        const total = Math.max(data?.data?.total_count ?? shops.length, shops.length);
        const shopsData = shops.map((u) => ({
          shopId: String(u.shopid),
          username: u.username ?? null,
          name: u.shopname?.trim() || u.username || `Shop ${u.shopid}`,
          badges: [
            u.is_official_shop ? 'Shopee Mall' : '',
            u.ps_plus ? 'Star+' : '',
          ].filter(Boolean),
          rating: u.shop_rating ?? null,
          followerCount: u.follower_count ?? null,
          productCount: u.products ?? null,
          responseRate: u.response_rate ?? null,
          responseTimeSeconds: u.response_time ?? null,
          location:
            u.items?.find((i) => i.item_basic?.shop_location)?.item_basic?.shop_location ?? null,
          url: `${BASE_URL}/${u.username || `shop/${u.shopid}`}`,
        }));
        if (shops.length === 0) {
          return {
            text: `No shops found for "${query}". Try a different keyword.`,
            data: { query, total, shops: shopsData },
          };
        }
        return {
          text: [
            `🏪 Shops matching "${query}"`,
            `📊 Showing ${shops.length} of ${formatCount(total)}`,
            '',
            shops.map((u, i) => formatShopResult(u, i + 1)).join('\n\n'),
          ].join('\n'),
          data: { query, total, shops: shopsData },
        };
      }),
  );

  defineTool(
    'get_shop_info',
    {
      description:
        "Get a Shopee seller's profile: name, Shopee Mall, Star+ and verified badges, shop rating, product and follower " +
        'counts, chat response rate and time, join date, last active, vacation status, and description. ' +
        "Pass the numeric shopId (from search_products or get_product_detail) or the shop's username. " +
        'Works without signing in.',
      inputSchema: {
        shopId: numericId('Numeric shop ID (from search_products or search_shops)').optional(),
        username: z
          .string()
          .optional()
          .describe('Shop username (with or without @), the part of the shop URL after the domain'),
      },
      outputSchema: {
        shopId: z.string(),
        name: z.string(),
        username: z.string().nullable(),
        badges: z.array(z.string()),
        rating: z.number().nullable(),
        productCount: z.number().nullable(),
        followerCount: z.number().nullable(),
        responseRate: z.number().nullable(),
        responseTimeSeconds: z.number().nullable(),
        joinedDate: z.string().nullable(),
        lastActiveAgoSeconds: z.number().nullable(),
        vacation: z.boolean(),
        description: z.string().nullable(),
        url: z.string(),
      },
      annotations: READ_ONLY,
    },
    async ({ shopId, username }) => {
      const handle = username?.replace(/^@/, '').trim();
      if (shopId && handle) throw new ToolError('Please provide only one of `shopId` or `username`.');
      if (!shopId && !handle)
        throw new ToolError('Please provide a `shopId` or a shop `username`.');

      return cached(['shop', shopId ?? `@${handle}`], async () => {
        const path = shopId ? `/shop/${shopId}` : `/${encodeURIComponent(handle!)}`;
        // Shop profiles are the one read Shopee still serves anonymously, so skip
        // the signed-out fast-fail: this works in read-only mode without a login.
        const data = await oranzeCapture<ShopBaseResponse>(
          oranzeUrl(path),
          'shop/get_shop_base_v2',
          { checkLogin: async () => true },
        );
        if (!data.data?.shopid) {
          // Broaden: search by the handle/name to find the likely shop.
          const want = handle ?? shopId ?? '';
          const found = await oranzeCapture<SearchUserResponse>(
            oranzeUrl(`/search_user?${new URLSearchParams({ keyword: want }).toString()}`),
            'search/search_user',
          ).catch(() => undefined);
          const users = found?.data?.users ?? [];
          const names = users.map((u) => `${u.shopname?.trim() || u.username || `Shop ${u.shopid}`} (${u.shopid}${u.username ? `, @${u.username}` : ''})`);
          const fuzzy =
            fuzzyMatch(want, users.map((u) => u.username ?? '')) ??
            fuzzyMatch(want, users.map((u) => u.shopname ?? ''));
          const retryId =
            users.find((u) => (u.username ?? '') === fuzzy || (u.shopname ?? '') === fuzzy)?.shopid;
          if (retryId) {
            const retry = await oranzeCapture<ShopBaseResponse>(
              oranzeUrl(`/shop/${retryId}`),
              'shop/get_shop_base_v2',
              { checkLogin: async () => true },
            ).catch(() => undefined);
            if (retry?.data?.shopid) {
              const s2 = retry.data;
              return {
                text: `ℹ️ No shop named "${want}" was found directly; showing the closest search match.\n\n` + formatShop(s2),
                data: {
                  shopId: String(s2.shopid),
                  name: s2.name,
                  username: s2.account?.username ?? null,
                  badges: [s2.is_official_shop ? 'Shopee Mall' : '', s2.is_preferred_plus_seller ? 'Star+' : '', s2.is_shopee_verified ? 'Verified' : ''].filter(Boolean),
                  rating: s2.rating_star ?? null,
                  productCount: s2.item_count ?? null,
                  followerCount: s2.follower_count ?? null,
                  responseRate: s2.response_rate ?? null,
                  responseTimeSeconds: s2.response_time ?? null,
                  joinedDate: s2.ctime ? new Date(s2.ctime * 1000).toISOString().slice(0, 10) : null,
                  lastActiveAgoSeconds: s2.last_active_time ? Math.max(0, Math.floor(Date.now() / 1000) - s2.last_active_time) : null,
                  vacation: Boolean(s2.vacation),
                  description: s2.description?.trim() ?? null,
                  url: `${BASE_URL}/${s2.account?.username ?? `shop/${s2.shopid}`}`,
                },
              };
            }
          }
          return {
            text: `ℹ️ Could not read shop ${want} on Shopee (it may not exist under that name or ID).${names.length ? ` Closest shops: ${names.slice(0, 5).join('; ')}.` : ''}`,
            data: {
              shopId: shopId ?? '',
              name: handle ?? '',
              username: handle ?? null,
              badges: [],
              rating: null,
              productCount: null,
              followerCount: null,
              responseRate: null,
              responseTimeSeconds: null,
              joinedDate: null,
              lastActiveAgoSeconds: null,
              vacation: false,
              description: null,
              url: handle ? `${BASE_URL}/${handle}` : BASE_URL,
            },
          };
        }
        const s = data.data;
        return {
          text: formatShop(s),
          data: {
            shopId: String(s.shopid),
            name: s.name,
            username: s.account?.username ?? null,
            badges: [
              s.is_official_shop ? 'Shopee Mall' : '',
              s.is_preferred_plus_seller ? 'Star+' : '',
              s.is_shopee_verified ? 'Verified' : '',
            ].filter(Boolean),
            rating: s.rating_star ?? null,
            productCount: s.item_count ?? null,
            followerCount: s.follower_count ?? null,
            responseRate: s.response_rate ?? null,
            responseTimeSeconds: s.response_time ?? null,
            joinedDate: s.ctime ? new Date(s.ctime * 1000).toISOString().slice(0, 10) : null,
            lastActiveAgoSeconds: s.last_active_time
              ? Math.max(0, Math.floor(Date.now() / 1000) - s.last_active_time)
              : null,
            vacation: Boolean(s.vacation),
            description: s.description?.trim() ?? null,
            url: `${BASE_URL}/${s.account?.username ?? `shop/${s.shopid}`}`,
          },
        };
      });
    },
  );

  defineTool(
    'get_shop_products',
    {
      description:
        'List the products one Shopee shop sells, with sorting and paging. Returns names, prices, units sold, ' +
        "ratings, product IDs, URLs, and the shop's total product count with paging. Needs a signed-in session. " +
        "Use it to browse a seller's catalogue after search_products or get_shop_info.",
      inputSchema: {
        shopId: numericId('Numeric shop ID (from search_products or search_shops)'),
        page: z.number().int().min(1).default(1).describe('Page number (default: 1)'),
        limit: limitArg(20,  'results to show from the page'),
        sort: z
          .enum(['popular', 'newest', 'top_sales', 'price_low', 'price_high'])
          .default('popular')
          .describe('Sort order (default: popular)'),
      },
      outputSchema: searchShape,
      annotations: READ_ONLY,
    },
    ({ shopId, page, limit, sort }) =>
      cached(['shop-products', shopId, page, limit, sort], async () => {
        // /shop/<id>/search redirects here; going direct saves a hop.
        const data = await oranzeCapture<SearchItemsResponse>(
          oranzeUrl(buildSearchPath({ shop: shopId }, page, sort)),
          'search/search_items',
        );

        const items = flattenSearchItems(data.items);
        const totalCount = data.total_count ?? 0;
        const structured = {
          totalCount,
          page,
          hasMore: !data.nomore,
          results: items.slice(0, limit).map(resultData),
        };
        if (items.length === 0) {
          return {
            text: `No products found for shop \`${shopId}\`${page > 1 ? ` on page ${page}` : ''}.`,
            data: structured,
          };
        }
        return {
          text: formatResultList(items, {
            title: `🏪 Products from shop \`${shopId}\``,
            page,
            limit,
            totalCount,
            nomore: data.nomore,
          }),
          data: structured,
        };
      }),
  );
}
