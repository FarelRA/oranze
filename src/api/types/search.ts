interface ItemRating {
  rating_star: number;
  rating_count: number[];
}

export interface ItemBasic {
  itemid: number;
  shopid: number;
  name: string;
  /** Price in the currency's smallest unit × 100000 (divide by 100000 for IDR). */
  price: number;
  price_min: number;
  price_max: number;
  price_before_discount: number;
  currency: string;
  stock: number;
  sold: number;
  historical_sold: number;
  discount?: number | string | null;
  item_rating: ItemRating;
  shop_location: string;
  is_official_shop: boolean;
}

// Newer search card shape
//
// Shopee has been migrating search results to a card-component format that
// leaves `item_basic` null and splits the product across `item_data` (numbers,
// rating, shop) and `item_card_displayed_asset` (name, image, location).
// Observed live on shopee.com.my; both shapes are handled (see
// flattenSearchItems), since which one a domain serves can change at any time.

interface CardDisplayPrice {
  /** Real amount × 100000, same scale as the legacy fields. */
  price: number;
  strikethrough_price?: number | null;
  original_price?: number | null;
  discount?: number | null;
  /** Set when `price` already has a shop voucher taken off: the price without it. */
  applied_product_promo_price?: number | null;
}

/** The shop voucher Shopee has folded into a displayed price. */
export interface ShopVoucherHint {
  voucher_code?: string | null;
  /** Amount taken off, × 100000 like prices. */
  voucher_discount?: number | null;
}

interface CardSoldCount {
  historical_sold_count?: number | null;
  monthly_sold_count?: number | null;
  /** Pre-formatted by Shopee, e.g. "20k+ sold". */
  historical_sold_count_text?: string | null;
  monthly_sold_count_text?: string | null;
}

interface CardItemData {
  itemid?: number;
  shopid?: number;
  item_card_display_price?: CardDisplayPrice | null;
  item_card_display_sold_count?: CardSoldCount | null;
  item_rating?: ItemRating | null;
  /** Recommendation feeds put the location here rather than on the displayed asset. */
  shop_data?: { shop_location?: string | null } | null;
}

interface CardDisplayedAsset {
  name?: string | null;
  shop_location?: string | null;
}

export interface SearchItem {
  /** Absent on recommendation-feed cards, which carry the ids in `item_data`. */
  itemid?: number;
  shopid?: number;
  /** Null on newer card-shaped results; the product then lives in the fields below. */
  item_basic?: ItemBasic | null;
  item_data?: CardItemData | null;
  item_card_displayed_asset?: CardDisplayedAsset | null;
  /**
   * Legacy shape: recommendation/ads cards with no top-level `item_basic` nest
   * their real product cards here.
   *
   * Newer cards reuse the key differently: `{item_id, shop_id, model_id, info}`
   * describing the SAME product, not extra ones. On a "virtual item" card the
   * top-level `itemid`/`shopid` are a synthetic selection-model placeholder that
   * `pdp/get_pc` rejects with error 266900504. The real purchasable listing is
   * here. (`info` is ad tracking; the ids are genuine.)
   */
  real_items?: Array<{
    item_basic?: ItemBasic;
    item_id?: number;
    shop_id?: number;
    model_id?: number;
  }>;
}

export interface SearchItemsResponse {
  error?: number;
  total_count: number;
  nomore: boolean;
  items: SearchItem[] | null;
}

/**
 * One product, normalised from whichever card shape Shopee returned, so the
 * formatting code doesn't have to care which one it was.
 */
export interface SearchResult {
  itemid: number;
  shopid: number;
  name: string;
  /** All prices are the real amount × 100000. */
  price: number;
  priceMin?: number;
  priceMax?: number;
  priceBeforeDiscount?: number;
  /** What it costs with the shop's voucher applied, when Shopee advertises one. */
  priceWithVoucher?: number;
  /** Absent on newer cards. Callers fall back to the region's currency. */
  currency?: string;
  ratingStar?: number;
  /** Discount percent when Shopee sends one (legacy `discount` or card price discount). */
  discountPercent?: number;
  sold?: number;
  /** Pre-formatted sold text when Shopee supplies one instead of a raw count. */
  soldText?: string;
  shopLocation?: string;
  /** Only the legacy shape reports Shopee Mall membership. */
  isOfficialShop?: boolean;
}

