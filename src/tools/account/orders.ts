import { z } from 'zod';
import { OranzeAPIError, oranzeCaptureAll, oranzeUrl } from '../../api/client.js';
import type { CollectedResponse } from '../../browser/capture.js';
import { CURRENCY } from '../../browser/config.js';
import { amount, formatPrice, truncate } from '../../utils/format.js';
import { ACCOUNT_READ, defineTool, limitArg } from '../shared.js';

/** "label_order_completed" → "Order completed". Shopee sends translation keys. */
export function humanizeLabel(key: string | undefined): string {
  if (!key) return 'Unknown';
  const words = key
    .replace(/^label_/, '')
    .replace(/_/g, ' ')
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

interface OrderItem {
  item_id: number;
  shop_id: number;
  model_id?: number;
  name: string;
  model_name?: string;
  amount: number;
  item_price?: number;
  order_price?: number;
}

export interface OrderCard {
  shop_info?: { shop_name?: string };
  product_info?: { item_groups?: Array<{ items?: OrderItem[] }> };
}

export const orderItems = (card: OrderCard): OrderItem[] =>
  (card.product_info?.item_groups ?? []).flatMap((g) => g.items ?? []);

/** "Name (variant) × 2 · Rp10.000" */
export function orderItemText(it: OrderItem, currency: string): string {
  const price = it.order_price ?? it.item_price;
  return (
    `${truncate(it.name, 90)}${it.model_name ? ` (${it.model_name})` : ''} × ${it.amount}` +
    (price !== undefined ? ` · ${formatPrice(price, currency)}` : '')
  );
}

interface OrderListDetail {
  status?: {
    status_label?: { text?: string };
    list_view_status_label?: { text?: string };
  };
  info_card?: {
    order_id: number;
    order_list_cards?: OrderCard[];
    product_count?: number;
    final_total?: number;
  };
}

/** The purchase-page tab → its `type` query param. */
export const ORDER_TABS: Record<string, number> = {
  all: 6,
  to_ship: 7,
  to_receive: 8,
  completed: 3,
  cancelled: 4,
};

/** Orders from every list response the page fetched while scrolling, de-duplicated. */
export function collectOrders(collected: CollectedResponse[]): OrderListDetail[] {
  const seen = new Set<number>();
  const out: OrderListDetail[] = [];
  for (const c of collected) {
    const j = c.json as {
      data?: { details_list?: OrderListDetail[] | null };
      new_data?: { order_or_checkout_data?: Array<{ order_list_detail?: OrderListDetail }> | null };
    };
    const list =
      j.data?.details_list ??
      (j.new_data?.order_or_checkout_data ?? []).map((e) => e.order_list_detail);
    for (const o of list ?? []) {
      const id = o?.info_card?.order_id;
      if (!o || !id || seen.has(id)) continue;
      seen.add(id);
      out.push(o);
    }
  }
  return out;
}

export const orderSummary = (o: OrderListDetail) => {
  const card = o.info_card!;
  return {
    orderId: String(card.order_id),
    status: humanizeLabel(
      o.status?.list_view_status_label?.text ?? o.status?.status_label?.text,
    ),
    shops: (card.order_list_cards ?? []).map((c) => ({
      name: c.shop_info?.shop_name ?? 'Shop',
      items: orderItems(c).map((it) => ({
        name: it.name,
        variant: it.model_name ?? null,
        quantity: it.amount,
        price: amount(it.order_price ?? it.item_price),
      })),
    })),
    total: amount(card.final_total),
  };
};

export function formatOrder(o: OrderListDetail, index: number): string {
  const card = o.info_card!;
  const status = humanizeLabel(
    o.status?.list_view_status_label?.text ?? o.status?.status_label?.text,
  );
  const lines = [`${index}. **Order \`${card.order_id}\`** · ${status}`];
  for (const c of card.order_list_cards ?? []) {
    if (c.shop_info?.shop_name) lines.push(`   🏪 ${c.shop_info.shop_name}`);
    lines.push(...orderItems(c).map((it) => `   • ${orderItemText(it, CURRENCY)}`));
  }
  if (card.final_total !== undefined) {
    lines.push(`   💰 Total: ${formatPrice(card.final_total, CURRENCY)}`);
  }
  return lines.join('\n');
}

export function registerGetOrders(): void {
  defineTool(
    'get_orders',
    {
      description:
        'List your Shopee orders: status, shop, items, and totals. Filter by tab ' +
        '(all, to_ship, to_receive, completed, cancelled). Use get_order_detail for tracking.',
      inputSchema: {
        status: z
          .enum(['all', 'to_ship', 'to_receive', 'completed', 'cancelled'])
          .default('all')
          .describe('Which purchase tab to read (default: all)'),
        limit: limitArg(30, 10, 'orders'),
      },
      outputSchema: {
        status: z.string(),
        orders: z.array(
          z.object({
            orderId: z.string(),
            status: z.string(),
            shops: z.array(
              z.object({
                name: z.string(),
                items: z.array(
                  z.object({
                    name: z.string(),
                    variant: z.string().nullable(),
                    quantity: z.number(),
                    price: z.number().nullable(),
                  }),
                ),
              }),
            ),
            total: z.number().nullable(),
          }),
        ),
      },
      annotations: ACCOUNT_READ,
    },
    async ({ status, limit }) => {
      const isOrderList = (c: CollectedResponse): boolean =>
        c.url.includes('order/get_order_list') ||
        c.url.includes('order/get_all_order_and_checkout_list');
      const listIsDone = (c: CollectedResponse[]): boolean => {
        const lists = c.filter(isOrderList);
        const last = lists.at(-1)?.json as
          | {
              data?: { details_list?: unknown[] | null };
              new_data?: { order_or_checkout_data?: unknown[] | null };
            }
          | undefined;
        const n = (last?.data?.details_list ?? last?.new_data?.order_or_checkout_data ?? [])
          .length;
        return lists.length > 0 && n === 0;
      };
      // Orders load 5 at a time as the list scrolls.
      const lists = await oranzeCaptureAll(
        oranzeUrl(`/user/purchase/?type=${ORDER_TABS[status]}`),
        {
          apiMatches: ['order/get_order_list', 'order/get_all_order_and_checkout_list'],
          until: {
            done: (c) => collectOrders(c.filter(isOrderList)).length >= limit || listIsDone(c),
            timeoutMs: Math.min(45000, 10000 + limit * 1200),
            scrollPx: 1200,
          },
          interact: async (_page, got) => got.filter(isOrderList),
        },
      );
      if (!lists.length) {
        throw new OranzeAPIError('Your order list did not load. Retry in a moment.');
      }
      const orders = collectOrders(lists).slice(0, limit);
      if (orders.length === 0) {
        return { text: `🧾 No orders in "${status}".`, data: { status, orders: [] } };
      }
      return {
        text: [`🧾 **Your orders** (${status}, ${orders.length} shown)`, '']
          .concat(orders.map((o, i) => formatOrder(o, i + 1)).join('\n\n'))
          .join('\n'),
        data: { status, orders: orders.map(orderSummary) },
      };
    },
  );
}
