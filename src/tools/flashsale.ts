import { z } from 'zod';
import { collectedJson, OranzeAPIError, oranzeCaptureAll, oranzeUrl } from '../api/client.js';
import type { FlashSaleItem, FlashSaleSession } from '../api/types/flashsale.js';
import type { CollectedResponse } from '../browser/capture.js';
import { BASE_URL, CURRENCY, TIMEZONE } from '../browser/config.js';
import { cached } from '../utils/cache.js';
import { amount, formatCount, formatDateTime, formatPrice } from '../utils/format.js';
import { defineTool, limitArg } from './shared.js';

const SESSIONS_API = 'flash_sale/get_all_sessions';
const ITEMS_API = 'flash_sale/flash_sale_batch_get_items';

interface SessionsPayload {
  data?: { sessions?: FlashSaleSession[] | null };
}
interface ItemsPayload {
  data?: { items?: FlashSaleItem[] | null };
}

/** All items across the batches the page fetched while scrolling, de-duplicated. */
export function collectFlashItems(collected: CollectedResponse[]): FlashSaleItem[] {
  const seen = new Set<string>();
  const out: FlashSaleItem[] = [];
  for (const c of collected) {
    if (!c.url.includes(ITEMS_API)) continue;
    for (const it of (c.json as ItemsPayload).data?.items ?? []) {
      const key = `${it.shopid}/${it.itemid}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(it);
    }
  }
  return out;
}

/** "7 of 600 sold": how much of the flash allocation is gone. */
export function flashStockText(it: FlashSaleItem): string {
  if (!it.flash_sale_stock || it.stock === undefined) return '';
  const sold = Math.max(0, it.flash_sale_stock - it.stock);
  const claimed = `📦 ${formatCount(sold)}/${formatCount(it.flash_sale_stock)} claimed`;
  return it.stock === 0 ? `🔥 Sold out (${claimed})` : claimed;
}

export function registerFlashSaleTools(): void {
  defineTool(
    'get_flash_sale',
    {
      description:
        "Show Shopee's current Flash Sale: the session's time window, the upcoming sessions, and the deals with " +
        'flash price, original price, discount, how much of the flash stock is sold, and product URLs. ' +
        'A higher `limit` takes longer, because deals load as the page scrolls.',
      inputSchema: { limit: limitArg(60, 20, 'deals to list') },
      outputSchema: {
        session: z
          .object({
            name: z.string().nullable(),
            ongoing: z.boolean(),
            startsAt: z.string(),
            endsAt: z.string(),
            timezone: z.string(),
          })
          .nullable(),
        upcomingStartsAt: z.array(z.string()),
        deals: z.array(
          z.object({
            itemId: z.string(),
            shopId: z.string(),
            name: z.string(),
            url: z.string(),
            price: z.number(),
            priceBeforeDiscount: z.number().nullable(),
            discount: z.string().nullable(),
            rating: z.number().nullable(),
            claimed: z.number().nullable(),
            stock: z.number().nullable(),
            totalStock: z.number().nullable(),
          }),
        ),
      },
      annotations: { readOnlyHint: true, idempotentHint: false, openWorldHint: true },
    },
    ({ limit }) =>
      cached(['flash', limit], async () => {
        // The page fetches deals in batches of ~16 as they scroll into view.
        const { sessions, items } = await oranzeCaptureAll(oranzeUrl('/flash_sale'), {
          apiMatches: [SESSIONS_API, ITEMS_API],
          until: {
            done: (c) => collectFlashItems(c).length >= limit,
            timeoutMs: Math.min(45000, 12000 + limit * 600),
            scrollPx: 900,
          },
          interact: async (_page, got) => ({
            sessions:
              (await collectedJson<SessionsPayload>(got, SESSIONS_API))?.data?.sessions ?? [],
            items: collectFlashItems(got),
          }),
        });
        if (items.length === 0) {
          throw new OranzeAPIError(
            'No flash-sale deals loaded. There may be no active session. If there is one, retry, since Shopee loads deals only as the page scrolls.',
          );
        }

        const current = sessions.find((s) => s.is_ongoing) ?? sessions[0];
        const lines: string[] = ['⚡ **Shopee Flash Sale**'];
        if (current) {
          lines.push(
            `🕒 ${current.is_ongoing ? 'Now' : 'Next'}: ${formatDateTime(current.start_time, false)} to ${formatDateTime(current.end_time, false)} (${TIMEZONE})`,
          );
        }
        const upcoming = sessions.filter(
          (s) => s !== current && s.start_time > (current?.start_time ?? 0),
        );
        if (upcoming.length) {
          lines.push(
            `⏭ Upcoming: ${upcoming.map((s) => formatDateTime(s.start_time, false)).join(', ')}`,
          );
        }
        lines.push('');

        const shown = items.slice(0, limit);
        shown.forEach((it, i) => {
          const before =
            it.price_before_discount && it.price_before_discount > it.price
              ? ` ~~${formatPrice(it.price_before_discount, CURRENCY)}~~`
              : '';
          const meta = [
            it.discount ? `🏷 ${it.discount}` : '',
            flashStockText(it),
            it.item_rating?.rating_star ? `⭐ ${it.item_rating.rating_star.toFixed(1)}` : '',
            `🆔 ${it.itemid}`,
          ].filter(Boolean);
          lines.push(`${i + 1}. **${it.name}**`);
          lines.push(`   💰 ${formatPrice(it.price, CURRENCY)}${before}`);
          lines.push(`   ${meta.join(' | ')}`);
          lines.push(`   🔗 ${BASE_URL}/product/${it.shopid}/${it.itemid}`);
          if (i < shown.length - 1) lines.push('');
        });
        if (shown.length < limit) {
          lines.push('', `ℹ️ Only ${shown.length} deals loaded within the time budget.`);
        }

        return {
          text: lines.join('\n'),
          data: {
            session: current
              ? {
                  name: current.name ?? null,
                  ongoing: Boolean(current.is_ongoing),
                  startsAt: new Date(current.start_time * 1000).toISOString(),
                  endsAt: new Date(current.end_time * 1000).toISOString(),
                  timezone: TIMEZONE,
                }
              : null,
            upcomingStartsAt: upcoming.map((s) => new Date(s.start_time * 1000).toISOString()),
            deals: shown.map((it) => ({
              itemId: String(it.itemid),
              shopId: String(it.shopid),
              name: it.name,
              url: `${BASE_URL}/product/${it.shopid}/${it.itemid}`,
              price: amount(it.price) ?? 0,
              priceBeforeDiscount: amount(it.price_before_discount),
              discount: it.discount ?? null,
              rating: it.item_rating?.rating_star ?? null,
              claimed:
                it.flash_sale_stock !== undefined && it.stock !== undefined
                  ? Math.max(0, it.flash_sale_stock - it.stock)
                  : null,
              stock: it.stock ?? null,
              totalStock: it.flash_sale_stock ?? null,
            })),
          },
        };
      }),
  );
}
