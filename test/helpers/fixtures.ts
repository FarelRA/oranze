import { readFileSync } from 'node:fs';
import type { PdpItem, PdpModel, PdpResponse } from '../../src/api/types/product.js';
import type { Rating } from '../../src/api/types/reviews.js';
import type { ItemBasic, SearchItem } from '../../src/api/types/search.js';
import type { CollectedResponse } from '../../src/browser/capture.js';
import type { CartItem } from '../../src/tools/cart/types.js';
import { lineKey } from '../../src/tools/checkout/ticks.js';

export function fakeItemBasic(overrides: Partial<ItemBasic> = {}): ItemBasic {
  return {
    itemid: 1,
    shopid: 1,
    name: 'Test Product',
    price: 1000000,
    price_min: 1000000,
    price_max: 1000000,
    price_before_discount: 0,
    currency: 'IDR',
    stock: 10,
    sold: 5,
    historical_sold: 5,
    item_rating: { rating_star: 4.5, rating_count: [] },
    shop_location: 'Jakarta',
    is_official_shop: false,
    ...overrides,
  };
}

/** A newer card-shaped result, as observed live on shopee.com.my. */
export function fakeCard(overrides: Partial<SearchItem> = {}): SearchItem {
  return {
    itemid: 43174409162,
    shopid: 1432004273,
    item_basic: null as unknown as ItemBasic,
    item_data: {
      item_card_display_price: {
        price: 22555000,
        strikethrough_price: 47806000,
        original_price: 47806000,
        discount: 53,
      },
      item_card_display_sold_count: {
        historical_sold_count: 23758,
        monthly_sold_count: 19370,
        historical_sold_count_text: '20k+ sold',
      },
      item_rating: { rating_star: 4.97, rating_count: [] },
    },
    item_card_displayed_asset: {
      name: 'Ugreen Nexode Power Bank 20000mAh 130W',
      shop_location: 'Selangor',
    },
    ...overrides,
  };
}

// flattenSearchItems: legacy item_basic shape (the #25 fix)

/** Models as returned for the UGREEN Nexode listing (shop 331309804). */
export function fakeModels(): PdpModel[] {
  return [
    {
      model_id: 139145426356,
      name: '200w 25 000mAh',
      price: 26900000,
      price_before_discount: 74750000,
      stock: null,
      has_stock: true,
      extinfo: { tier_index: [0], is_pre_order: false },
    },
    {
      model_id: 139145426358,
      name: '100w 12 000mAh',
      price: 18209000,
      price_before_discount: 42250000,
      stock: null,
      has_stock: false,
      extinfo: { tier_index: [2], is_pre_order: true },
    },
  ];
}

export function fakeRating(overrides: Partial<Rating> = {}): Rating {
  return {
    rating_star: 4,
    comment: 'Bagus\nsekali',
    author_username: 'buyer1',
    anonymous: false,
    ctime: 1771988322,
    like_count: 3,
    images: ['a', 'b'],
    videos: [{}],
    product_items: [{ model_name: 'Red,M' }],
    ...overrides,
  };
}

// Issue #57: single-SKU listings on shopee.com.my carry a placeholder tier.
export const placeholderItem = {
  item_id: 1,
  shop_id: 1,
  title: 't',
  tier_variations: [{ name: '', options: [''] }],
} as PdpItem;

export const wattages = {
  item_id: 1,
  shop_id: 1,
  title: 't',
  tier_variations: [
    { name: 'Model', options: ['【45W】 3 Ports', '【65W】 3 Ports', '【100W】 4 Ports'] },
  ],
} as PdpItem;

export const mousePdp = {
  item: {
    item_id: 47060432055,
    shop_id: 78730497,
    title: 'Mouse Wireless',
    currency: 'IDR',
    brand: 'ProtoArc',
    condition: 1,
    item_rating: { rating_star: 4.87, rating_count: [] },
    categories: [{ display_name: 'Komputer' }, { display_name: 'Mouse' }],
    stock: 120,
    shop_location: 'KOTA JAKARTA PUSAT',
  },
  product_price: {
    price: { single_value: 29577200000, range_min: -1, range_max: -1 },
    price_before_discount: { single_value: 48800000000, range_min: -1, range_max: -1 },
    final_price_info: {
      final_price_vouchers: {
        shop_voucher: { voucher_code: 'SVC-1', voucher_discount: 914800000 },
      },
    },
  },
  product_review: { total_rating_count: 1234, sold_count_display: '1,2rb' },
  product_shipping: {
    shipping_fee_info: {
      ship_from_location: 'Jakarta',
      price: { single_value: -1, range_min: 900000000, range_max: 1900000000 },
    },
  },
  shop_detailed: {
    shopid: 78730497,
    name: 'ProtoArc Official',
    rating_star: 4.9,
    is_official_shop: true,
  },
} as unknown as NonNullable<PdpResponse['data']>;

export const fakeOrder = (id: number) => ({
  status: { list_view_status_label: { text: 'label_completed' } },
  info_card: {
    order_id: id,
    final_total: 58900000000,
    order_list_cards: [
      {
        shop_info: { shop_id: 1, shop_name: 'iconcomp' },
        product_info: {
          item_groups: [
            {
              items: [
                {
                  item_id: 5,
                  shop_id: 1,
                  name: 'NVME 256GB',
                  model_name: 'Hitam',
                  amount: 1,
                  order_price: 65000000000,
                },
              ],
            },
          ],
        },
      },
    ],
  },
});

export const loggedIn = async () => true;

export const loggedOut = async () => false;

export const cartLine = (o: Partial<CartItem>): CartItem => ({
  itemid: 1,
  shopid: 10,
  modelid: 100,
  name: 'Item',
  price: 100000,
  quantity: 1,
  checkout: false,
  ...o,
});

// The live checkout/get, with a name, phone, address, email and payment method planted.
export const PERSONAL = [
  'Budi Santoso',
  '6281299990000',
  'Kenanga',
  'Kebayoran',
  '12160',
  'budi.santoso@example.com',
  '987654321',
  'Transfer Bank',
];

export const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as T;

export const cartUpdate = (body: object, json: object = { error: 0 }): CollectedResponse => ({
  url: 'https://x/api/v4/cart/update',
  postData: JSON.stringify(body),
  json,
});

export const briefs = (actionType: number, ...items: object[]): object => ({
  action_type: actionType,
  updated_shop_order_ids: [{ shopid: 10, item_briefs: items }],
});

/** A cart whose ticks `restoreTicks` reads and clicks; `sticks` is whether a click holds. */
export function fakeTickedCart(lines: CartItem[], sticks: boolean) {
  const stats = { reads: 0, clicks: 0 };
  const read = async (): Promise<CartItem[]> => {
    stats.reads++;
    return lines.map((l) => ({ ...l }));
  };
  const toggle = async (line: CartItem): Promise<boolean> => {
    stats.clicks++;
    const real = lines.find((l) => lineKey(l) === lineKey(line));
    if (real && sticks) real.checkout = !real.checkout;
    return true;
  };
  return { stats, read, toggle };
}
