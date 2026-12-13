import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CollectedResponse } from '../../src/browser/capture.js';
import {
  categoryPath,
  findCategory,
  formatCategories,
  formatCategoryListing,
  recommendItems,
} from '../../src/tools/discover/categories.js';
import type {
  CategoryTreeResponse,
  RecommendResponse,
} from '../../src/tools/discover/categories.js';
import { formatRecommendations, pdpFeed } from '../../src/tools/discover/recommendations.js';
import {
  formatSuggestions,
  hintFor,
  hintKeywords,
  trendingQueries,
} from '../../src/tools/discover/suggestions.js';
import type { SearchHintResponse, TrendingResponse } from '../../src/tools/discover/suggestions.js';
import { fixture } from '../helpers/fixtures.js';

test('hintKeywords: completions in Shopee’s order', () => {
  const list = hintKeywords(fixture<SearchHintResponse>('search-hint.json'));
  assert.equal(list[0], 'mouse wireless');
  assert.ok(list.includes('mouse wireless silent click'));
  assert.equal(new Set(list).size, list.length);
});

test('hintKeywords and trendingQueries: drop blanks and duplicates', () => {
  assert.deepEqual(
    hintKeywords({ keywords: [{ keyword: ' a ' }, { keyword: '' }, { keyword: 'a' }] }),
    ['a'],
  );
  assert.deepEqual(trendingQueries({ data: null }), []);
});

test('trendingQueries: reads data.queries[].text', () => {
  const list = trendingQueries(fixture<TrendingResponse>('search-suggestion-popsearch.json'));
  assert.equal(list[0], 'Airpods 5');
  assert.equal(list.length, 8);
});

test('hintFor: picks the response for the whole query, not a keystroke prefix', () => {
  const at = (keyword: string): CollectedResponse => ({
    url: `https://shopee.co.id/api/v4/search/search_hint?keyword=${encodeURIComponent(keyword)}&search_type=0`,
    postData: '',
    json: { keywords: [{ keyword }] },
  });
  const got = [at('m'), at('mouse'), at('mouse wirel')];
  assert.equal(hintFor(got, 'mouse wirel'), got[2]);
  assert.equal(hintFor(got, 'mouse w'), undefined);
});

test('formatSuggestions: numbered list pointing at search_products', () => {
  const out = formatSuggestions('🔥 Trending', ['Airpods 5', 'DJI Pocket 4']);
  assert.ok(out.includes('1. Airpods 5\n2. DJI Pocket 4'));
  assert.ok(out.includes('search_products'));
});

test('findCategory: finds top-level and nested storefront categories', () => {
  const tree = fixture<CategoryTreeResponse>('category-tree.json').data!.category_list!;
  assert.equal(findCategory(tree, 11044364)?.display_name, 'Komputer & Aksesoris');
  assert.equal(findCategory(tree, 11044371)?.display_name, 'Monitor');
  // A PDP catid is a different numbering and is not in the tree.
  assert.equal(findCategory(tree, 100644), undefined);
});

test('categoryPath: the slug Shopee uses for its category pages', () => {
  assert.equal(
    categoryPath({ catid: 11044364, display_name: 'Komputer & Aksesoris' }),
    '/Komputer-Aksesoris-cat.11044364',
  );
  assert.equal(categoryPath({ catid: 1, display_name: ' & ' }), '/category-cat.1');
});

test('formatCategories: top level with subcategory counts, and one parent’s children', () => {
  const tree = fixture<CategoryTreeResponse>('category-tree.json').data!.category_list!;
  const top = formatCategories(tree);
  assert.ok(top.includes('1. Elektronik | 🆔 `11044258` | 4 subcategories'));
  assert.ok(top.includes('different numbering'));
  const sub = formatCategories(tree[2].children!, tree[2]);
  assert.ok(sub.startsWith('🗂 **Komputer & Aksesoris** (`11044364`): 4 subcategories'));
  assert.ok(sub.includes('2. Monitor | 🆔 `11044371`'));
  assert.ok(!sub.includes('subcategories\n2.'));
});

test('recommendItems: reads the category feed’s cards, location from shop_data', () => {
  const data = fixture<RecommendResponse>('recommend-category.json');
  const items = recommendItems(data);
  assert.equal(items.length, 3);
  assert.equal(items[0].itemid, 23638688149);
  assert.equal(items[0].shopid, 276836305);
  assert.equal(items[0].shopLocation, 'KOTA JAKARTA BARAT');
  assert.equal(items[0].price, 100000000);
  assert.equal(recommendItems({ data: { units: [{ item: null }] } }).length, 0);
});

test('formatCategoryListing: total, sort and product entries', () => {
  const data = fixture<RecommendResponse>('recommend-category.json');
  const out = formatCategoryListing(
    { catid: 11044364, display_name: 'Komputer & Aksesoris' },
    recommendItems(data).slice(0, 2),
    data.data!.total!,
    'recommended',
  );
  assert.ok(out.includes('**Komputer & Aksesoris** (`11044364`), recommended'));
  assert.ok(out.includes('443 products | showing 2'));
  assert.ok(out.includes('2. **Blue Switch Keyboard'));
  assert.ok(out.includes('https://shopee.co.id/product/276836305/23638688149'));
});

test('pdpFeed: tells the PDP’s two feeds apart and ignores other products', () => {
  const item = '51221790595';
  const post = (extra: string, itemid = item): string =>
    `{"offset":0,"shopid":1432633614,"itemid":${itemid},"catid":100644${extra}}`;
  const similar: CollectedResponse = {
    url: 'https://shopee.co.id/api/v4/recommend/pdp_recommend',
    postData: post(',"view_session_id":"x"'),
    json: fixture('recommend-pdp-similar.json'),
  };
  const sameShop: CollectedResponse = {
    url: 'https://shopee.co.id/api/v4/recommend/recommend_v2',
    postData: post(',"bundle":"product_detail_page_ftss"'),
    json: fixture('recommend-pdp-same-shop.json'),
  };
  const otherBundle: CollectedResponse = {
    url: 'https://shopee.co.id/api/v4/recommend/recommend_v2',
    postData: post(',"bundle":"some_other_bundle"'),
    json: {},
  };
  const got = [otherBundle, similar, sameShop];
  assert.equal(pdpFeed(got, 'similar', item), similar);
  assert.equal(pdpFeed(got, 'same_shop', item), sameShop);
  assert.equal(pdpFeed(got, 'similar', '1'), undefined);
  assert.equal(pdpFeed([otherBundle], 'same_shop', item), undefined);
});

test('formatRecommendations: titled by kind, with the voucher price split out', () => {
  const items = recommendItems(fixture<RecommendResponse>('recommend-pdp-same-shop.json'));
  assert.equal(items.length, 3);
  const out = formatRecommendations(
    'same_shop',
    { shopId: '1432633614', itemId: '51221790595' },
    'ProtoArc EM11',
    items,
  );
  assert.ok(out.startsWith('🧭 **More from the same shop** for "ProtoArc EM11"'));
  assert.ok(out.includes('3. **ProtoArc EM18 Mouse Ultra Tipis'));
  // The card's price has a shop voucher folded in; the entry shows both.
  assert.ok(out.includes('Rp304.920 | 🎟 Rp295.772 with shop voucher'));
  const similar = formatRecommendations('similar', { shopId: '1', itemId: '2' }, undefined, items);
  assert.ok(similar.startsWith('🧭 **Similar products** for item `2`'));
});

