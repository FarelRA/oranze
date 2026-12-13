import type { ItemBasic, SearchItem, SearchResult } from '../../api/types/search.js';
import { asNumber } from '../../utils/format.js';

/** A discount percent from either shape: a number, or text like "33%" / "-33%". */
function discountPercentOf(v: number | string | null | undefined): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : undefined;
  const n = Number(String(v ?? '').replace(/[%]/g, '').trim());
  const abs = Math.abs(n);
  return Number.isFinite(abs) && abs > 0 ? abs : undefined;
}

function fromItemBasic(b: ItemBasic): SearchResult {
  return {
    itemid: b.itemid,
    shopid: b.shopid,
    name: b.name,
    price: b.price,
    priceMin: b.price_min,
    priceMax: b.price_max,
    priceBeforeDiscount: b.price_before_discount,
    currency: b.currency,
    ratingStar: asNumber(b.item_rating?.rating_star) ?? undefined,
    discountPercent: discountPercentOf(b.discount),
    sold: b.historical_sold || b.sold,
    shopLocation: b.shop_location,
    isOfficialShop: b.is_official_shop,
  };
}

function fromCard(it: SearchItem): SearchResult | null {
  const d = it.item_data ?? undefined;
  const asset = it.item_card_displayed_asset ?? undefined;
  const p = d?.item_card_display_price ?? undefined;
  const name = asset?.name?.trim();

  // Without a name or a price there's nothing worth showing.
  if (!name || !p || typeof p.price !== 'number') return null;

  const soldCount = d?.item_card_display_sold_count ?? undefined;
  const before = p.original_price ?? p.strikethrough_price ?? undefined;
  // When a shop voucher is folded into `price`, this is the price without it.
  const unvouchered = p.applied_product_promo_price ?? 0;
  const hasVoucher = unvouchered > p.price;

  // On a "virtual item" card the top-level ids are a synthetic selection-model
  // placeholder that pdp/get_pc rejects (266900504); real_items holds the actual
  // listing. Display still comes from the card the user sees.
  const real = it.real_items?.[0];

  return {
    itemid: real?.item_id ?? it.itemid ?? d?.itemid ?? 0,
    shopid: real?.shop_id ?? it.shopid ?? d?.shopid ?? 0,
    name,
    price: hasVoucher ? unvouchered : p.price,
    priceWithVoucher: hasVoucher ? p.price : undefined,
    priceBeforeDiscount: before ?? undefined,
    // Newer cards carry no currency field at all. It is left undefined so the caller
    // falls back to the region's currency.
    currency: undefined,
    ratingStar: asNumber(d?.item_rating?.rating_star) ?? undefined,
    discountPercent: discountPercentOf(p.discount),
    sold: soldCount?.historical_sold_count ?? soldCount?.monthly_sold_count ?? undefined,
    soldText:
      soldCount?.historical_sold_count_text ?? soldCount?.monthly_sold_count_text ?? undefined,
    shopLocation: asset?.shop_location ?? d?.shop_data?.shop_location ?? undefined,
    // No Shopee Mall equivalent is exposed on these cards (`shopee_verified` is a
    // different, seller-level flag), so the badge is simply omitted.
    isOfficialShop: undefined,
  };
}

/**
 * Flatten a search response into products, detecting each card's shape
 * individually rather than assuming one shape per domain. Shopee is rolling the
 * newer card format out per-market, and a single response can mix forms.
 *
 * Order matters: newer cards also carry a `real_items` array, but there it
 * describes the same product (see fromCard) rather than extra ones, so the
 * legacy fan-out is only tried once both other shapes have been ruled out.
 */
export function flattenSearchItems(items: SearchItem[] | null | undefined): SearchResult[] {
  return (items ?? []).flatMap((it) => {
    // 1. Legacy plain card.
    if (it.item_basic) return [fromItemBasic(it.item_basic)];

    // 2. Newer card shape: the product lives on the card itself.
    if (it.item_data || it.item_card_displayed_asset) {
      const card = fromCard(it);
      if (card) return [card];
    }

    // 3. Legacy recommendation/ads card nesting real products.
    if (it.real_items?.length) {
      return it.real_items
        .map((ri) => ri.item_basic)
        .filter((b): b is ItemBasic => Boolean(b))
        .map(fromItemBasic);
    }

    return [];
  });
}
