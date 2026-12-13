import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PdpItem, PdpModel, PdpResponse } from '../../src/api/types/product.js';
import { modelOptionLabels, pickModel } from '../../src/tools/cart/buy-box.js';
import { formatAdded, formatCart, summarizeCart } from '../../src/tools/cart/format.js';
import { findControl, lineUpdates, matchCartLine, rowOf } from '../../src/tools/cart/rows.js';
import { DELETE, fakeCartRow, FakeEl, inFakeCart } from '../helpers/fake-dom.js';
import { briefs, cartLine, cartUpdate, placeholderItem } from '../helpers/fixtures.js';

test('formatCart: groups by shop and totals quantity × price', () => {
  const text = formatCart(
    [
      {
        shops: [{ shopid: 1, shopname: 'Toko A' }],
        items: [
          {
            itemid: 10,
            shopid: 1,
            modelid: 5,
            name: 'Kaos',
            model_name: 'Hitam',
            price: 5000000,
            quantity: 2,
          },
        ],
      },
      { shops: [{ shopid: 2, shopname: 'Empty' }], items: [] },
    ],
    'IDR',
  );
  assert.ok(text.startsWith('🛒 **Shopee Cart**: 2 items, Rp100 before vouchers & shipping'));
  assert.ok(text.includes('🏪 **Toko A**'));
  assert.ok(text.includes('• Kaos (Hitam)'));
  assert.ok(text.includes('2 × Rp50 = Rp100 | model_id: `5`'));
  assert.ok(!text.includes('Empty'));
});

test('formatCart: an empty cart says so', () => {
  assert.equal(formatCart([], 'IDR'), '🛒 Your Shopee cart is empty.');
});

test('summarizeCart: whole-unit totals, line totals and tick state', () => {
  const s = summarizeCart(
    [
      {
        shops: [{ shopid: 1, shopname: 'Toko A' }],
        items: [
          {
            itemid: 10,
            shopid: 1,
            modelid: 5,
            name: 'Kaos',
            model_name: 'Hitam',
            price: 5000000,
            price_before_discount: 7000000,
            quantity: 2,
            checkout: true,
          },
        ],
      },
    ],
    'IDR',
  );
  assert.equal(s.itemCount, 2);
  assert.equal(s.subtotal, 100);
  assert.deepEqual(s.shops[0].items[0], {
    itemId: '10',
    modelId: '5',
    name: 'Kaos',
    variant: 'Hitam',
    quantity: 2,
    unitPrice: 50,
    lineTotal: 100,
    priceBeforeDiscount: 70,
    ticked: true,
    url: 'https://shopee.co.id/product/1/10',
  });
});

test('modelOptionLabels: maps a model’s tier indexes to option labels', () => {
  const item = {
    item_id: 1,
    shop_id: 1,
    title: 't',
    tier_variations: [
      { name: 'Warna', options: ['Merah', 'Biru'] },
      { name: 'Ukuran', options: ['M', 'L'] },
    ],
  } as PdpItem;
  const model = {
    model_id: 9,
    name: 'Biru,L',
    price: 1,
    extinfo: { tier_index: [1, 1] },
  } as PdpModel;
  assert.deepEqual(modelOptionLabels(item, model), [
    { label: 'Biru', optional: false },
    { label: 'L', optional: false },
  ]);
});

test('modelOptionLabels: null when the indexes don’t line up with the tiers', () => {
  const item = {
    item_id: 1,
    shop_id: 1,
    title: 't',
    tier_variations: [{ name: 'Warna', options: ['Merah'] }],
  } as PdpItem;
  const model = { model_id: 9, name: 'x', price: 1, extinfo: { tier_index: [3] } } as PdpModel;
  assert.equal(modelOptionLabels(item, model), null);
});

test('modelOptionLabels: a listing without variants needs no clicks', () => {
  const item = { item_id: 1, shop_id: 1, title: 't' } as PdpItem;
  assert.deepEqual(modelOptionLabels(item, { model_id: 1, name: '', price: 1 }), []);
});

test('modelOptionLabels: a single-option tier is an optional click', () => {
  const item = {
    item_id: 1,
    shop_id: 1,
    title: 't',
    tier_variations: [
      { name: 'Model', options: ['EM16 Black'] },
      { name: 'Ukuran', options: ['M', 'L'] },
    ],
  } as PdpItem;
  const model = { model_id: 9, name: 'x', price: 1, extinfo: { tier_index: [0, 1] } } as PdpModel;
  assert.deepEqual(modelOptionLabels(item, model), [
    { label: 'EM16 Black', optional: true },
    { label: 'L', optional: false },
  ]);
  const single = { ...item, tier_variations: [{ name: 'Model', options: ['EM16 Black'] }] };
  const only = { model_id: 9, name: 'x', price: 1, extinfo: { tier_index: [0] } } as PdpModel;
  assert.deepEqual(modelOptionLabels(single, only), [{ label: 'EM16 Black', optional: true }]);
});

test('pickModel: the only variant by default, the requested one by id', () => {
  const one = {
    item_id: 1,
    shop_id: 1,
    title: 't',
    models: [{ model_id: 7, name: 'A', price: 1 }],
  };
  assert.equal(pickModel(one as PdpItem)?.model_id, 7);
  assert.equal(pickModel({ ...one, models: [] } as PdpItem), undefined);
  const two = { ...one, models: [...one.models, { model_id: 8, name: 'B', price: 1 }] } as PdpItem;
  assert.equal(pickModel(two, '8')?.name, 'B');
});

test('pickModel: refuses an ambiguous, unknown or sold-out variant', () => {
  const item = {
    item_id: 1,
    shop_id: 1,
    title: 't',
    models: [
      { model_id: 7, name: 'A', price: 1 },
      { model_id: 8, name: 'B', price: 1, has_stock: false },
    ],
  } as PdpItem;
  assert.throws(() => pickModel(item), /has 2 variants/);
  assert.throws(() => pickModel(item, '9'), /not a variant/);
  assert.throws(() => pickModel(item, '8'), /out of stock/);
});

test('formatAdded: reports the add even when Shopee left the price block out', () => {
  // This runs after the item is in the cart; a throw here would invite a
  // retry that adds it a second time.
  const item = { title: 'Kabel USB-C', currency: 'IDR' } as PdpItem;
  const bare = formatAdded({ item } as PdpResponse['data'], undefined, 2, 'https://x/p', null);
  assert.ok(bare.startsWith('✅ Added to your Shopee cart.\n📦 Kabel USB-C\n🔢 Quantity: 2\n'));

  const model = { model_id: 8, name: '2m', price: 2500000000 } as PdpModel;
  const sent = formatAdded(
    { item } as PdpResponse['data'],
    model,
    1,
    'https://x/p',
    '{"modelid":9}',
  );
  assert.ok(sent.includes('📦 Kabel USB-C (2m)\n🔢 Quantity: 1 × Rp25.000'));
  assert.ok(sent.endsWith('⚠️ Shopee recorded model_id 9, not 8. Check your cart.'));
});

test('modelOptionLabels: a placeholder tier with an empty option needs no clicks (#57)', () => {
  const model = { model_id: 9, name: '', price: 1, extinfo: { tier_index: [0] } } as PdpModel;
  assert.deepEqual(modelOptionLabels(placeholderItem, model), []);
});

test('modelOptionLabels: a placeholder tier beside a real one is skipped by position', () => {
  const item = {
    ...placeholderItem,
    tier_variations: [
      { name: '', options: [''] },
      { name: 'Ukuran', options: ['M', 'L'] },
    ],
  } as PdpItem;
  const model = { model_id: 9, name: 'L', price: 1, extinfo: { tier_index: [0, 1] } } as PdpModel;
  assert.deepEqual(modelOptionLabels(item, model), [{ label: 'L', optional: false }]);
});

test('matchCartLine: by item, by item and variant, and never a guess between variants', () => {
  const lines = [
    { itemid: 1, shopid: 9, modelid: 10, name: 'A', price: 1, quantity: 1 },
    { itemid: 1, shopid: 9, modelid: 11, name: 'A', price: 1, quantity: 2 },
    { itemid: 2, shopid: 9, modelid: 20, name: 'B', price: 1, quantity: 1 },
  ];
  assert.equal(matchCartLine(lines, { itemId: '2' }).modelid, 20);
  assert.equal(matchCartLine(lines, { itemId: '1', modelId: '11' }).quantity, 2);
  assert.throws(() => matchCartLine(lines, { itemId: '1' }), /in your cart in 2 variants/);
  assert.throws(() => matchCartLine(lines, { itemId: '3' }), /Item 3 is not in your cart/);
  assert.throws(
    () => matchCartLine(lines, { shopId: '8', itemId: '2' }),
    /Item 8\/2 is not in your cart/,
  );
});

test('cart rows: a variant acts on its own row, not one whose text merely contains it', () => {
  // "L" is inside "XL" and inside the title; the XL row comes first.
  const xl = fakeCartRow('/Kaos-Polos-L-i.9.77?x=1', 'Kaos Polos L', 'Hitam,XL');
  const l = fakeCartRow('/Kaos-Polos-L-i.9.77?x=1', 'Kaos Polos L', 'L');
  const line = { shopid: 9, itemid: 77, variant: 'L' };
  const hit = inFakeCart([xl.row, l.row], { line, control: DELETE, act: 'click' });
  assert.deepEqual(hit, { rows: 1, clicked: true, value: null });
  assert.deepEqual([xl.del.clicks, l.del.clicks], [0, 1]);

  inFakeCart([xl.row, l.row], { line: { ...line, variant: 'Hitam,XL' }, act: 'click' });
  assert.deepEqual([xl.box.clicks, l.box.clicks], [1, 0]);
});

test('cart rows: nothing is clicked unless exactly one row matches', () => {
  const a = fakeCartRow('/Kaos-i.9.77', 'Kaos', 'Merah');
  const b = fakeCartRow('/Kaos-i.9.77', 'Kaos', 'Biru');
  const line = { shopid: 9, itemid: 77, variant: '' };
  const two = inFakeCart([a.row, b.row], { line, control: DELETE, act: 'click' });
  assert.deepEqual(two, { rows: 2, clicked: false, value: null });
  const none = inFakeCart([a.row, b.row], {
    line: { ...line, variant: 'Hijau' },
    control: DELETE,
    act: 'click',
  });
  assert.equal(none.rows, 0);
  assert.deepEqual([a.del.clicks, b.del.clicks, a.box.clicks, b.box.clicks], [0, 0, 0, 0]);
});

test('cart rows: an item ID that starts another item ID does not match its row', () => {
  const long = fakeCartRow('/Topi-i.9.771', 'Topi', '');
  const short = fakeCartRow('/Kaos-i.9.77', 'Kaos', '');
  const line = { shopid: 9, itemid: 77, variant: '' };
  assert.equal(inFakeCart([long.row, short.row], { line, control: DELETE, act: 'click' }).rows, 1);
  assert.deepEqual([long.del.clicks, short.del.clicks], [0, 1]);
  assert.equal(inFakeCart([long.row], { line, control: DELETE, act: 'click' }).rows, 0);
});

test('cart rows: reads the quantity box beside a button, and leaves a disabled one alone', () => {
  const only = fakeCartRow('/Kaos-i.9.77', 'Kaos', '', 3);
  assert.equal(inFakeCart([only.row], { control: '^increase$', act: 'read' }).value, '3');
  only.plus.disabled = true;
  const line = { shopid: 9, itemid: 77, variant: '' };
  const hit = inFakeCart([only.row], { line, control: '^increase$', act: 'click' });
  assert.deepEqual([hit.clicked, only.plus.clicks], [false, 0]);
});

test('cart rows: looking for a row touches nothing', () => {
  const only = fakeCartRow('/Kaos-i.9.77', 'Kaos', '');
  const line = { shopid: 9, itemid: 77, variant: '' };
  assert.deepEqual(inFakeCart([only.row], { line, act: 'find' }), {
    rows: 1,
    clicked: false,
    value: null,
  });
  assert.equal(only.box.clicks, 0);
  assert.equal(inFakeCart([], { line, act: 'find' }).rows, 0);
});

test('rowOf: the variation label is only needed when the item is in the cart twice', () => {
  const red = cartLine({ itemid: 2, modelid: 200, model_name: 'Red' });
  const blue = cartLine({ itemid: 2, modelid: 201, model_name: 'Blue' });
  const hub = cartLine({ itemid: 1, model_name: 'Grey' });
  assert.equal(rowOf(red, [hub, red, blue]).variant, 'Red');
  assert.equal(rowOf(hub, [hub, red, blue]).variant, '');
});

test('lineUpdates: counts only accepted updates to this exact item and variant', () => {
  const line = { itemid: 77, modelid: 5 };
  const got = [
    cartUpdate(briefs(2, { itemid: 77, modelid: 5 })),
    cartUpdate(briefs(2, { itemid: 77, modelid: 6 })), // the other variant's row was clicked
    cartUpdate(briefs(2, { itemid: 771, modelid: 5 })),
    cartUpdate(briefs(2, { itemid: 77, modelid: 55 })),
    cartUpdate(briefs(1, { itemid: 77, modelid: 5 }), { error: 5, error_msg: 'limit' }),
    cartUpdate(briefs(4, { itemid: 77, modelid: 5 })),
    { url: 'https://x/api/v4/cart/update', postData: 'not json "action_type":2', json: {} },
  ];
  assert.equal(lineUpdates(got, line, '12').length, 1);
  assert.equal(lineUpdates(got, { itemid: 77 }, '12').length, 3, 'no variant: the item is enough');
});

test('formatCart: ticked lines, strikethrough price and line total', () => {
  const text = formatCart(
    [
      {
        shops: [{ shopid: 1, shopname: 'Toko' }],
        items: [
          {
            itemid: 10,
            shopid: 1,
            modelid: 5,
            name: 'Kaos',
            price: 5000000,
            price_before_discount: 7000000,
            quantity: 2,
            checkout: true,
          },
        ],
      },
    ],
    'IDR',
  );
  assert.ok(text.includes('2 × Rp50 ~~Rp70~~ = Rp100'));
  assert.ok(text.includes('ticked for checkout'));
});

test('findControl: read act returns the quantity box value, disabled buttons refuse', () => {
  const { row, del } = fakeCartRow('https://x/product/1/10-i.1.10', 'Kaos', '');
  const body = new FakeEl('body', {}, [row]);
  (globalThis as { document?: unknown }).document = body;
  try {
    const line = { shopid: 1, itemid: 10, variant: '' };
    const read = findControl({ line, control: 'increase', act: 'read' });
    assert.equal(read.value, '1');
    assert.equal(read.rows, 1);
    del.disabled = true;
    const clicked = findControl({ line, control: 'delete', act: 'click' });
    assert.equal(clicked.clicked, false);
  } finally {
    delete (globalThis as { document?: unknown }).document;
  }
});

test('summarizeCart: missing shop and variant fields fall back cleanly', () => {
  const s = summarizeCart(
    [
      {
        items: [
          {
            itemid: 10,
            shopid: 1,
            name: 'Kaos',
            price: 5000000,
            quantity: 1,
            currency: 'MYR',
          },
        ],
      },
      {
        shops: [{ shopid: 7 }],
        items: [
          {
            itemid: 11,
            shopid: 7,
            modelid: 0,
            name: 'Topi',
            price: 3000000,
            price_before_discount: 3000000,
            quantity: 1,
          },
        ],
      },
      { shops: [{ shopid: 9, shopname: 'Empty' }] },
    ],
    'IDR',
  );
  assert.equal(s.currency, 'MYR');
  assert.equal(s.itemCount, 2);
  assert.equal(s.subtotal, 80);
  assert.equal(s.shops.length, 2);
  assert.equal(s.shops[0].shopId, null);
  assert.equal(s.shops[0].name, 'Shop ?');
  assert.equal(s.shops[0].items[0].modelId, null);
  assert.equal(s.shops[0].items[0].variant, null);
  assert.equal(s.shops[0].items[0].priceBeforeDiscount, null);
  assert.equal(s.shops[0].items[0].ticked, false);
  assert.equal(s.shops[1].name, 'Shop 7');
  assert.equal(s.shops[1].items[0].priceBeforeDiscount, null);
});

test('formatCart: bare lines, single quantity and unnamed shops', () => {
  const text = formatCart(
    [
      {
        items: [
          {
            itemid: 10,
            shopid: 1,
            name: 'Kaos',
            price: 5000000,
            price_before_discount: 5000000,
            quantity: 1,
          },
        ],
      },
      {
        shops: [{ shopid: 7 }],
        items: [{ itemid: 11, shopid: 7, name: 'Topi', price: 3000000, quantity: 1 }],
      },
    ],
    'IDR',
  );
  assert.ok(text.startsWith('🛒 **Shopee Cart**: 2 items, Rp80 before vouchers & shipping'));
  assert.ok(text.includes('🏪 **Shop ?**'));
  assert.ok(text.includes('🏪 **Shop 7**'));
  assert.ok(text.includes('• Kaos\n    1 × Rp50 | 🔗'));
  assert.ok(!text.includes('model_id:'));
  assert.ok(!text.includes('~~'));
});

test('formatCart: one item reads singular', () => {
  const text = formatCart(
    [
      {
        shops: [{ shopid: 1, shopname: 'Toko' }],
        items: [{ itemid: 10, shopid: 1, name: 'Kaos', price: 5000000, quantity: 1 }],
      },
    ],
    'IDR',
  );
  assert.ok(text.startsWith('🛒 **Shopee Cart**: 1 item, Rp50 before vouchers & shipping'));
});

test('formatAdded: no item block at all still reports the add', () => {
  const text = formatAdded(undefined, undefined, 1, 'https://x/p', '{"modelid":3}');
  assert.ok(text.includes('📦 Item\n🔢 Quantity: 1\n'));
  assert.ok(!text.includes('recorded model_id'));
});

