import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import type { ItemBasic, SearchItem } from '../../src/api/types/search.js';
import { flattenSearchItems } from '../../src/tools/search/cards.js';
import {
  buildSearchPath,
  formatResultList,
  resultData,
  searchShape,
} from '../../src/tools/search/format.js';
import { fakeCard, fakeItemBasic } from '../helpers/fixtures.js';

test('flattenSearchItems: normalises plain cards with item_basic', () => {
  const b = fakeItemBasic({ itemid: 1, name: 'Legacy', shop_location: 'Jakarta' });
  const items: SearchItem[] = [{ itemid: 1, shopid: 1, item_basic: b }];
  const [r] = flattenSearchItems(items);
  assert.equal(r.name, 'Legacy');
  assert.equal(r.price, 1000000);
  assert.equal(r.currency, 'IDR');
  assert.equal(r.shopLocation, 'Jakarta');
  assert.equal(r.ratingStar, 4.5);
});

test('flattenSearchItems: flattens a recommendation/ads card with real_items', () => {
  // Reproduces the exact crash from #25: a card with no top-level item_basic,
  // whose real products are nested under real_items.
  const b1 = fakeItemBasic({ itemid: 1 });
  const b2 = fakeItemBasic({ itemid: 2 });
  const adsCard = {
    itemid: 0,
    shopid: 0,
    item_basic: null as unknown as ItemBasic,
    real_items: [{ item_basic: b1 }, { item_basic: b2 }],
  };
  assert.deepEqual(
    flattenSearchItems(adsCard ? [adsCard] : []).map((r) => r.itemid),
    [1, 2],
  );
});

test('flattenSearchItems: mixes plain and ads cards in order', () => {
  const plain = fakeItemBasic({ itemid: 1 });
  const nested = fakeItemBasic({ itemid: 2 });
  const items = [
    { itemid: 1, shopid: 1, item_basic: plain },
    {
      itemid: 0,
      shopid: 0,
      item_basic: null as unknown as ItemBasic,
      real_items: [{ item_basic: nested }],
    },
  ];
  assert.deepEqual(
    flattenSearchItems(items).map((r) => r.itemid),
    [1, 2],
  );
});

test('flattenSearchItems: drops a card with neither item_basic nor real_items', () => {
  const dead = { itemid: 0, shopid: 0, item_basic: null as unknown as ItemBasic };
  assert.deepEqual(flattenSearchItems([dead]), []);
});

test('flattenSearchItems: drops null item_basic entries nested in real_items', () => {
  const good = fakeItemBasic({ itemid: 1 });
  const card = {
    itemid: 0,
    shopid: 0,
    item_basic: null as unknown as ItemBasic,
    real_items: [{ item_basic: good }, { item_basic: null as unknown as ItemBasic }],
  };
  assert.deepEqual(
    flattenSearchItems([card]).map((r) => r.itemid),
    [1],
  );
});

test('flattenSearchItems: handles null/undefined items list', () => {
  assert.deepEqual(flattenSearchItems(null), []);
  assert.deepEqual(flattenSearchItems(undefined), []);
});

test('flattenSearchItems: reads a newer card with item_basic null', () => {
  const [r] = flattenSearchItems([fakeCard()]);
  assert.equal(r.name, 'Ugreen Nexode Power Bank 20000mAh 130W');
  assert.equal(r.itemid, 43174409162);
  assert.equal(r.shopid, 1432004273);
  assert.equal(r.price, 22555000);
  assert.equal(r.priceBeforeDiscount, 47806000);
  assert.equal(r.ratingStar, 4.97);
  assert.equal(r.shopLocation, 'Selangor');
});

test('flattenSearchItems: prefers Shopee pre-formatted sold text on newer cards', () => {
  const [r] = flattenSearchItems([fakeCard()]);
  assert.equal(r.soldText, '20k+ sold');
  assert.equal(r.sold, 23758);
});

test('flattenSearchItems: leaves currency undefined on newer cards', () => {
  // Newer cards carry no currency field; the caller falls back to the region's.
  const [r] = flattenSearchItems([fakeCard()]);
  assert.equal(r.currency, undefined);
});

test('flattenSearchItems: a newer card with real_items stays one product', () => {
  // real_items on a newer card describes the SAME product, not extra ones.
  // Fanning it out would emit a duplicate per entry.
  const card = fakeCard({
    real_items: [
      { item_id: 24782704787, shop_id: 64923440, info: 'AB:711473|...' },
    ] as unknown as SearchItem['real_items'],
  });
  assert.equal(flattenSearchItems([card]).length, 1);
});

test('flattenSearchItems: virtual cards resolve identity from real_items', () => {
  // Some newer cards are "virtual item" placeholders: the top-level ids are a
  // synthetic selection model that pdp/get_pc rejects with 266900504. The real
  // purchasable listing is in real_items[0]. Use that for links and lookups.
  const card = fakeCard({
    itemid: 43174409162,
    shopid: 1432004273,
    real_items: [
      { item_id: 24782704787, shop_id: 64923440, info: 'AB:711473|...' },
    ] as unknown as SearchItem['real_items'],
  });
  const [r] = flattenSearchItems([card]);
  assert.equal(r.itemid, 24782704787, 'should use the real item id');
  assert.equal(r.shopid, 64923440, 'should use the real shop id');
  // Display still comes from the card the user actually sees.
  assert.equal(r.name, 'Ugreen Nexode Power Bank 20000mAh 130W');
  assert.equal(r.price, 22555000);
});

test('flattenSearchItems: a newer card without real_items keeps its own ids', () => {
  const [r] = flattenSearchItems([fakeCard()]);
  assert.equal(r.itemid, 43174409162);
  assert.equal(r.shopid, 1432004273);
});

test('flattenSearchItems: drops a newer card missing a name or price', () => {
  const noName = fakeCard({ item_card_displayed_asset: { name: '', shop_location: 'Selangor' } });
  assert.deepEqual(flattenSearchItems([noName]), []);
  const noPrice = fakeCard({ item_data: { item_card_display_price: null } });
  assert.deepEqual(flattenSearchItems([noPrice]), []);
});

test('flattenSearchItems: handles a response mixing both shapes', () => {
  const legacy = { itemid: 1, shopid: 1, item_basic: fakeItemBasic({ itemid: 1 }) };
  const out = flattenSearchItems([legacy, fakeCard()]);
  assert.deepEqual(
    out.map((r) => r.itemid),
    [1, 43174409162],
  );
});

test('buildSearchPath: plain query maps sort and zero-based page', () => {
  const qs = new URLSearchParams(buildSearchPath('laptop', 2, 'price_low').split('?')[1]);
  assert.equal(qs.get('keyword'), 'laptop');
  assert.equal(qs.get('page'), '1');
  assert.equal(qs.get('sortBy'), 'price');
  assert.equal(qs.get('order'), 'asc');
  assert.equal(qs.get('minPrice'), null);
});

test('buildSearchPath: filters become the search page’s own params', () => {
  const path = buildSearchPath('keyboard', 1, 'relevance', {
    minPrice: 200000,
    maxPrice: 500000,
    minRating: 4,
    location: 'DKI Jakarta',
    officialMallOnly: true,
  });
  const qs = new URLSearchParams(path.split('?')[1]);
  assert.equal(qs.get('minPrice'), '200000');
  assert.equal(qs.get('maxPrice'), '500000');
  assert.equal(qs.get('ratingFilter'), '4');
  assert.equal(qs.get('locations'), 'DKI Jakarta');
  assert.equal(qs.get('officialMall'), 'true');
});

test('buildSearchPath: a shop target lists that shop’s catalogue, most popular first', () => {
  assert.equal(
    buildSearchPath({ shop: '123' }, 2, 'popular'),
    '/search?shop=123&page=1&sortBy=pop',
  );
});

test('buildSearchPath: officialMallOnly=false adds no param', () => {
  assert.ok(
    !buildSearchPath('x', 1, 'relevance', { officialMallOnly: false }).includes('officialMall'),
  );
});

test('search cards: a voucher price is shown beside the price everyone pays', () => {
  const card = (display: object) => ({
    itemid: 1,
    shopid: 2,
    item_card_displayed_asset: { name: 'Mouse' },
    item_data: { item_card_display_price: display },
  });
  const [withVoucher, plain] = flattenSearchItems([
    card({ price: 29577200000, applied_product_promo_price: 30492000000 }),
    card({ price: 30492000000, applied_product_promo_price: 30492000000 }),
  ] as SearchItem[]);
  assert.equal(withVoucher.price, 30492000000);
  assert.equal(withVoucher.priceWithVoucher, 29577200000);
  assert.equal(plain.price, 30492000000);
  assert.equal(plain.priceWithVoucher, undefined);

  const text = formatResultList([withVoucher, plain], {
    title: 't',
    page: 1,
    limit: 5,
    totalCount: 2,
    nomore: true,
  });
  assert.match(text, /💰 Rp304\.920 \| 🎟 Rp295\.772 with shop voucher/);
  assert.equal(text.match(/with shop voucher/g)?.length, 1);
});

test('resultData: whole-unit prices, matching the advertised output schema', () => {
  const legacy = resultData({
    itemid: 1,
    shopid: 2,
    name: 'Laptop',
    price: 1500000000000,
    priceMin: 1500000000000,
    priceMax: 1800000000000,
    priceBeforeDiscount: 2000000000000,
    currency: 'IDR',
    ratingStar: 4.8,
    sold: 321,
    shopLocation: 'Jakarta',
  });
  assert.deepEqual(z.object(searchShape).shape.results.element.parse(legacy), legacy);
  assert.deepEqual(
    [legacy.price, legacy.priceMax, legacy.priceBeforeDiscount, legacy.sold, legacy.itemId],
    [15000000, 18000000, 20000000, '321', '1'],
  );

  const card = resultData({
    itemid: 3,
    shopid: 4,
    name: 'Mouse',
    price: 30492000000,
    priceWithVoucher: 29577200000,
    soldText: '10RB+ terjual',
  });
  assert.deepEqual(
    [card.price, card.priceMax, card.priceWithVoucher, card.rating, card.sold, card.location],
    [304920, null, 295772, null, '10RB+ terjual', null],
  );
});

test('flattenSearchItems: discount percent from legacy shapes', () => {
  const one = (discount: number | string | null) =>
    flattenSearchItems([{ item_basic: fakeItemBasic({ discount }) as ItemBasic }])[0];
  assert.equal(one(38).discountPercent, 38);
  assert.equal(one('-25%').discountPercent, 25);
  assert.equal(one(0).discountPercent, undefined);
  assert.equal(one(null).discountPercent, undefined);
});

test('resultData: a genuine zero priceMin wins over price', () => {
  const d = resultData({
    itemid: 1,
    shopid: 2,
    name: 'Free',
    price: 100000000,
    priceMin: 0,
  } as unknown as Parameters<typeof resultData>[0]);
  assert.equal(d.price, 0);
});

test('buildSearchPath: unknown sort falls back to relevance', () => {
  assert.ok(buildSearchPath('mouse', 1, 'bogus').includes('sortBy=relevancy'));
  assert.ok(buildSearchPath('mouse', 3, 'price_low').includes('page=2'));
});

