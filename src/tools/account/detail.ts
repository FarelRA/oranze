import { z } from 'zod';
import { oranzeCapture, oranzeCaptureAll, oranzeUrl } from '../../api/client.js';
import { BASE_URL, CURRENCY } from '../../browser/config.js';
import { amount, formatDateTime, formatPrice } from '../../utils/format.js';
import { ACCOUNT_READ, defineTool, numericId } from '../shared.js';
import { collectOrders, humanizeLabel, ORDER_TABS, orderItems, orderItemText } from './orders.js';
import type { OrderCard } from './orders.js';

interface TrackingEvent {
  ctime: number;
  description?: string;
}

export interface OrderDetail {
  status?: { status_label?: { text?: string } };
  pc_shipping?: {
    fulfilment_carrier?: { text?: string };
    forder_shipping_info_list?: Array<{
      tracking_number?: string;
      tracking_info_list?: TrackingEvent[] | null;
    }> | null;
  };
  info_card?: {
    parcel_cards?: OrderCard[];
    subtotal?: number;
    final_total?: number;
    currency?: string;
  };
  payment_method?: { payment_channel_name?: { text?: string } };
  pc_processing_info?: {
    order_sn?: string;
    create_time?: number;
    pay_time?: number;
    shipping_confirm_time?: number;
    delivery_time?: number;
    complete_time?: number;
    is_rated?: boolean;
  };
}

type ProcessingInfo = NonNullable<OrderDetail['pc_processing_info']>;

/** The order lifecycle moments Shopee timestamps, in order. */
function timelineRows(p: ProcessingInfo): Array<[string, number | undefined]> {
  return [
    ['Ordered', p.create_time],
    ['Paid', p.pay_time],
    ['Shipped', p.shipping_confirm_time],
    ['Delivered', p.delivery_time],
    ['Completed', p.complete_time],
  ];
}

/** Order detail without the delivery address or phone number Shopee also returns. */
export function formatOrderDetail(orderId: string, d: OrderDetail): string {
  const currency = d.info_card?.currency || CURRENCY;
  const p = d.pc_processing_info ?? {};
  const lines = [
    `🧾 **Order \`${orderId}\`**${p.order_sn ? ` (${p.order_sn})` : ''}`,
    `📌 Status: ${humanizeLabel(d.status?.status_label?.text)}`,
    '',
    '📦 **Items:**',
  ];
  for (const c of d.info_card?.parcel_cards ?? []) {
    if (c.shop_info?.shop_name) lines.push(`  🏪 ${c.shop_info.shop_name}`);
    lines.push(
      ...orderItems(c).map(
        (it) =>
          `  • ${orderItemText(it, currency)} | 🔗 ${BASE_URL}/product/${it.shop_id}/${it.item_id}`,
      ),
    );
  }
  if (
    d.info_card?.subtotal !== undefined &&
    d.info_card.subtotal !== d.info_card?.final_total
  ) {
    lines.push(`  Subtotal: ${formatPrice(d.info_card.subtotal, currency)}`);
  }
  if (d.info_card?.final_total !== undefined) {
    lines.push(`  💰 Total paid: ${formatPrice(d.info_card.final_total, currency)}`);
  }
  const pay = d.payment_method?.payment_channel_name?.text;
  if (pay) lines.push(`  💳 Payment: ${pay}`);

  const steps = timelineRows(p).filter(([, t]) => t && t > 0);
  if (steps.length) {
    lines.push('', '🗓 **Timeline:**', ...steps.map(([l, t]) => `  ${l}: ${formatDateTime(t!)}`));
  }

  const carrier = d.pc_shipping?.fulfilment_carrier?.text;
  const parcels = d.pc_shipping?.forder_shipping_info_list ?? [];
  if (carrier || parcels.length) {
    lines.push('', '🚚 **Shipping:**');
    if (carrier) lines.push(`  Courier: ${carrier}`);
    for (const parcel of parcels) {
      if (parcel.tracking_number) lines.push(`  Tracking no.: ${parcel.tracking_number}`);
      for (const ev of parcel.tracking_info_list ?? []) {
        lines.push(`  • ${formatDateTime(ev.ctime)} · ${(ev.description ?? '').trim()}`);
      }
    }
  }
  if (p.is_rated === false && p.complete_time) lines.push('', '⭐ Not rated yet.');
  return lines.join('\n');
}

export function registerGetOrderDetail(): void {
  defineTool(
    'get_order_detail',
    {
      description:
        'One of your orders in detail: status, items, total paid, payment channel, ' +
        'timeline, courier, tracking number and latest tracking events. Your address and phone are omitted.',
      inputSchema: { orderId: numericId('Order ID (from get_orders)') },
      outputSchema: {
        orderId: z.string(),
        orderSn: z.string().nullable(),
        status: z.string(),
        currency: z.string(),
        items: z.array(
          z.object({
            name: z.string(),
            variant: z.string().nullable(),
            quantity: z.number(),
            price: z.number().nullable(),
            url: z.string(),
          }),
        ),
        subtotal: z.number().nullable(),
        totalPaid: z.number().nullable(),
        paymentChannel: z.string().nullable(),
        timeline: z.array(z.object({ label: z.string(), at: z.string() })),
        courier: z.string().nullable(),
        trackingNumbers: z.array(z.string()),
        trackingEvents: z.array(z.object({ at: z.string(), description: z.string() })),
        rated: z.boolean().nullable(),
      },
      annotations: ACCOUNT_READ,
    },
    async ({ orderId }) => {
      const fetchDetail = (id: string) =>
        oranzeCapture<{
          error?: number;
          error_msg?: string;
          data?: OrderDetail;
        }>(oranzeUrl(`/user/purchase/order/${id}`), 'order/get_order_detail');
      let data = await fetchDetail(orderId);
      let fuzzyNote = '';
      let effectiveOrderId = orderId;
      if (!data.data) {
        // Broaden: fuzzy-match the ID against the recent order list, then
        // retry with the matched ID; otherwise answer not-found with the
        // recent IDs so the caller can pick the right one.
        const lists = await oranzeCaptureAll(oranzeUrl(`/user/purchase/?type=${ORDER_TABS.all}`), {
          apiMatches: ['order/get_order_list', 'order/get_all_order_and_checkout_list'],
          interact: async (_page, got) => got,
        }).catch(() => []);
        const listed = collectOrders(lists as never);
        const ids = listed.map((o) => String(o.info_card?.order_id ?? ''));
        const w = orderId.trim().toLowerCase();
        const matched = listed.find(
          (o) => ids[listed.indexOf(o)] && (ids[listed.indexOf(o)].toLowerCase().includes(w) || w.includes(ids[listed.indexOf(o)].toLowerCase())),
        );
        if (matched) {
          effectiveOrderId = String(matched.info_card?.order_id);
          data = await fetchDetail(effectiveOrderId);
          if (data.data) fuzzyNote = `ℹ️ Matched order ${effectiveOrderId} for "${orderId}".\n\n`;
        }
        if (!data.data) {
          return {
            text: `ℹ️ Order "${orderId}" is not in your recent order list. Recent orders: ${ids.filter(Boolean).slice(0, 10).join(', ') || 'none'}. Use get_orders for valid IDs.`,
            data: {
              orderId,
              orderSn: null,
              status: 'not found',
              currency: CURRENCY,
              items: [],
              subtotal: null,
              totalPaid: null,
              paymentChannel: null,
              timeline: [],
              courier: null,
              trackingNumbers: [],
              trackingEvents: [],
              rated: null,
            },
          };
        }
      }
      const d = data.data;
      const p = d.pc_processing_info ?? {};
      const parcels = d.pc_shipping?.forder_shipping_info_list ?? [];
      const timeline = timelineRows(p);
      return {
        text: fuzzyNote + formatOrderDetail(effectiveOrderId, d),
        data: {
          orderId,
          orderSn: p.order_sn ?? null,
          status: humanizeLabel(d.status?.status_label?.text),
          currency: d.info_card?.currency || CURRENCY,
          items: (d.info_card?.parcel_cards ?? []).flatMap((c) =>
            orderItems(c).map((it) => ({
              name: it.name,
              variant: it.model_name ?? null,
              quantity: it.amount,
              price: amount(it.order_price ?? it.item_price),
              url: `${BASE_URL}/product/${it.shop_id}/${it.item_id}`,
            })),
          ),
          subtotal: amount(d.info_card?.subtotal),
          totalPaid: amount(d.info_card?.final_total),
          paymentChannel: d.payment_method?.payment_channel_name?.text ?? null,
          timeline: timeline
            .filter(([, t]) => t && t > 0)
            .map(([label, t]) => ({ label, at: new Date(t! * 1000).toISOString() })),
          courier: d.pc_shipping?.fulfilment_carrier?.text ?? null,
          trackingNumbers: parcels.flatMap((x) =>
            x.tracking_number ? [x.tracking_number] : [],
          ),
          trackingEvents: parcels.flatMap((x) =>
            (x.tracking_info_list ?? []).map((ev) => ({
              at: new Date(ev.ctime * 1000).toISOString(),
              description: (ev.description ?? '').trim(),
            })),
          ),
          rated: p.is_rated ?? null,
        },
      };
    },
  );
}
