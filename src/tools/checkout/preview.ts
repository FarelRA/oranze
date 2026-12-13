import { formatPrice } from '../../utils/format.js';

export interface CheckoutGetResponse {
  error?: number | null;
  error_msg?: string;
  checkout_price_data?: {
    price_breakdown?: Array<{ id?: string; name?: string; value?: number }> | null;
    merchandise_subtotal?: number;
    shipping_subtotal?: number;
    buyer_service_fee?: number;
    insurance_subtotal?: number;
    total_payable?: number;
  } | null;
  promotion_data?: {
    use_coins?: boolean;
    coin_info?: { coin_used?: number } | null;
    voucher_info?: { voucher_code?: string | null; discount_value?: number } | null;
  } | null;
  shoporders?: Array<{
    shop?: { shop_name?: string };
    items?: Array<{
      name?: string;
      model_name?: string | null;
      quantity?: number;
      price?: number;
      insurances?: Array<{ name?: string; premium?: number; selected?: boolean }> | null;
    }> | null;
    shipping_fee?: number;
  }> | null;
  shipping_orders?: Array<{
    shoporder_indexes?: number[] | null;
    selected_logistic_channelid?: number;
    logistics?: {
      logistic_channels?: Record<
        string,
        {
          channel_data?: { name?: string } | null;
          delivery_data?: { min_days?: number; max_days?: number } | null;
        }
      > | null;
    } | null;
  }> | null;
  can_checkout?: boolean;
}

/** Everything preview_checkout reports. Money is raw (× 100000). Nothing personal fits here. */
export interface CheckoutPreview {
  shops: Array<{
    name: string;
    items: Array<{ name: string; variant: string | null; quantity: number; price: number }>;
    shippingFee: number;
    courier: string | null;
    deliveryDays: string | null;
  }>;
  breakdown: Array<{ label: string; amount: number }>;
  /** Damage protection Shopee ticked by default, already in the total. */
  protection: { name: string; amount: number } | null;
  coinsUsed: number;
  voucher: { code: string | null; discount: number } | null;
  totalPayable: number;
  canCheckout: boolean;
}

const BREAKDOWN_LABELS: Record<string, string> = {
  merchandise_total: 'Merchandise subtotal',
  estimated_shipping_fee: 'Shipping',
  buyer_service_fee: 'Service fee',
  insurance_price_before_discount: 'Damage protection',
  insurance_discount: 'Damage protection discount',
};

/** Copy out the whitelisted fields. The address, phone, name and payment data are never read. */
export function checkoutPreviewFrom(res: CheckoutGetResponse): CheckoutPreview {
  const price = res.checkout_price_data ?? {};
  const shoporders = res.shoporders ?? [];

  const shops = shoporders.map((so, i) => {
    const shipping = (res.shipping_orders ?? []).find((s) => s.shoporder_indexes?.includes(i));
    const channel =
      shipping?.selected_logistic_channelid !== undefined
        ? shipping.logistics?.logistic_channels?.[String(shipping.selected_logistic_channelid)]
        : undefined;
    const { min_days: min, max_days: max } = channel?.delivery_data ?? {};
    return {
      name: so.shop?.shop_name ?? 'Shop',
      items: (so.items ?? []).map((it) => ({
        name: it.name ?? 'Item',
        variant: it.model_name || null,
        quantity: it.quantity ?? 1,
        price: it.price ?? 0,
      })),
      shippingFee: so.shipping_fee ?? 0,
      courier: channel?.channel_data?.name ?? null,
      deliveryDays:
        min && max
          ? min === max
            ? `${min} day${min === 1 ? '' : 's'}`
            : `${min}-${max} days`
          : null,
    };
  });

  const breakdown = (price.price_breakdown ?? [])
    .filter((b) => b.value)
    .map((b) => ({
      label: BREAKDOWN_LABELS[b.id ?? ''] ?? b.name ?? b.id ?? 'Other',
      amount: b.value ?? 0,
    }));
  const fallback: Array<[string, number | undefined]> = [
    ['Merchandise subtotal', price.merchandise_subtotal],
    ['Shipping', price.shipping_subtotal],
    ['Service fee', price.buyer_service_fee],
    ['Damage protection', price.insurance_subtotal],
  ];

  const chosen = shoporders
    .flatMap((so) => so.items ?? [])
    .flatMap((it) => (it.insurances ?? []).filter((ins) => ins.selected));
  const promo = res.promotion_data;
  const voucherDiscount = promo?.voucher_info?.discount_value ?? 0;

  return {
    shops,
    breakdown: breakdown.length
      ? breakdown
      : fallback.flatMap(([label, amount]) => (amount ? [{ label, amount }] : [])),
    protection: chosen.length
      ? {
          name: chosen[0].name ?? 'Damage protection',
          amount: chosen.reduce((sum, ins) => sum + (ins.premium ?? 0), 0),
        }
      : null,
    coinsUsed: promo?.use_coins ? (promo.coin_info?.coin_used ?? 0) : 0,
    voucher:
      voucherDiscount > 0
        ? { code: promo?.voucher_info?.voucher_code ?? null, discount: voucherDiscount }
        : null,
    totalPayable: price.total_payable ?? 0,
    canCheckout: res.can_checkout !== false,
  };
}

const signed = (raw: number, currency: string): string =>
  raw < 0 ? `-${formatPrice(-raw, currency)}` : formatPrice(raw, currency);

export function formatCheckoutPreview(p: CheckoutPreview, currency: string): string {
  const lines = ['🧾 **Checkout preview**', ''];
  for (const shop of p.shops) {
    lines.push(`🏪 **${shop.name}**`);
    for (const it of shop.items) {
      const lineTotal =
        it.quantity > 1 ? ` = ${formatPrice(it.price * it.quantity, currency)}` : '';
      lines.push(
        `  • ${it.name}${it.variant ? ` (${it.variant})` : ''}: ${it.quantity} × ${formatPrice(it.price, currency)}${lineTotal}`,
      );
    }
    const courier = [shop.courier, shop.deliveryDays].filter(Boolean).join(', ');
    lines.push(
      `  🚚 Shipping${courier ? ` (${courier})` : ''}: ${formatPrice(shop.shippingFee, currency)}`,
      '',
    );
  }
  lines.push('💰 **Price breakdown**');
  for (const b of p.breakdown) lines.push(`  ${b.label}: ${signed(b.amount, currency)}`);
  lines.push(`  **Total payable: ${formatPrice(p.totalPayable, currency)}**`, '');

  if (p.voucher) {
    lines.push(
      `🎟 Voucher applied${p.voucher.code ? ` (\`${p.voucher.code}\`)` : ''}: -${formatPrice(p.voucher.discount, currency)}`,
    );
  }
  lines.push(p.coinsUsed ? `🪙 ${p.coinsUsed} Shopee Coins applied` : '🪙 No Shopee Coins applied');
  if (p.protection) {
    lines.push(
      `⚠️ Shopee pre-ticks damage protection ("${p.protection.name}", ${formatPrice(p.protection.amount, currency)}) ` +
        'on its checkout page, and the total above includes it. Untick it there if you do not want it.',
    );
  }
  if (!p.canCheckout) {
    lines.push('⚠️ Shopee would not accept this order as it stands; its checkout page says why.');
  }
  lines.push(
    '',
    'Shipping uses your saved default address and courier. Nothing was ordered or paid.',
  );
  return lines.join('\n');
}
