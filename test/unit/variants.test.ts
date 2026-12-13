import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PdpItem, PdpModel } from '../../src/api/types/product.js';
import { buildVariantRows, stockTargets } from '../../src/tools/variants/stock.js';
import { fakeModels } from '../helpers/fixtures.js';

test('buildVariantRows: maps model id, name and prices', () => {
  const [a, b] = buildVariantRows(fakeModels());
  assert.equal(a.modelId, 139145426356);
  assert.equal(a.name, '200w 25 000mAh');
  assert.equal(a.price, 26900000);
  assert.equal(a.priceBeforeDiscount, 74750000);
  assert.equal(b.modelId, 139145426358);
});

test('buildVariantRows: falls back to has_stock when no counts were gathered', () => {
  // get_pc leaves numeric stock null, so availability is all we can report.
  const [a, b] = buildVariantRows(fakeModels());
  assert.equal(a.stock, undefined);
  assert.equal(a.inStock, true);
  assert.equal(b.inStock, false);
});

test('buildVariantRows: folds in exact counts keyed by variant name', () => {
  const stock = new Map([
    ['200w 25 000mAh', 229],
    ['100w 12 000mAh', 244],
  ]);
  const [a, b] = buildVariantRows(fakeModels(), stock);
  assert.equal(a.stock, 229);
  assert.equal(b.stock, 244);
});

test('buildVariantRows: a variant missing from the stock map keeps availability only', () => {
  // Clicking can fail for one option without invalidating the rest.
  const [a, b] = buildVariantRows(fakeModels(), new Map([['200w 25 000mAh', 229]]));
  assert.equal(a.stock, 229);
  assert.equal(b.stock, undefined);
  assert.equal(b.inStock, false);
});

test('buildVariantRows: zero stock is reported, not treated as missing', () => {
  const [a] = buildVariantRows(fakeModels(), new Map([['200w 25 000mAh', 0]]));
  assert.equal(a.stock, 0, '0 must survive: a sold-out count is real data');
});

test('buildVariantRows: carries the pre-order flag', () => {
  const [a, b] = buildVariantRows(fakeModels());
  assert.equal(a.isPreOrder, false);
  assert.equal(b.isPreOrder, true);
});

test('buildVariantRows: handles a listing with no models', () => {
  assert.deepEqual(buildVariantRows(null), []);
  assert.deepEqual(buildVariantRows(undefined), []);
  assert.deepEqual(buildVariantRows([]), []);
});

test('stockTargets: one target per model across multiple axes, filtered by match', () => {
  const item = {
    item_id: 1,
    shop_id: 1,
    title: 't',
    tier_variations: [
      { name: 'Colour', options: ['Red', 'Blue'] },
      { name: 'Size', options: ['S', 'L'] },
    ],
    models: [
      { model_id: 1, name: 'Red,S', price: 100000, extinfo: { tier_index: [0, 0] } },
      { model_id: 2, name: 'Red,L', price: 100000, extinfo: { tier_index: [0, 1] } },
      { model_id: 3, name: 'Blue,S', price: 100000, extinfo: { tier_index: [1, 0] } },
    ],
  } as PdpItem;
  assert.deepEqual(stockTargets(item), [
    {
      name: 'Red,S',
      labels: [
        { label: 'Red', optional: false },
        { label: 'S', optional: false },
      ],
    },
    {
      name: 'Red,L',
      labels: [
        { label: 'Red', optional: false },
        { label: 'L', optional: false },
      ],
    },
    {
      name: 'Blue,S',
      labels: [
        { label: 'Blue', optional: false },
        { label: 'S', optional: false },
      ],
    },
  ]);
  assert.deepEqual(
    stockTargets(item, 'blue').map((t) => t.name),
    ['Blue,S'],
  );
  assert.deepEqual(stockTargets(undefined), []);
});

test('buildVariantRows: exact zero stock stays zero, before-discount passes through', () => {
  const rows = buildVariantRows(
    [
      { model_id: 1, name: 'A', price: 100000, price_before_discount: 200000, has_stock: true },
      { model_id: 2, name: 'B', price: 100000 },
    ] as unknown as PdpModel[],
    new Map([['A', 0]]),
  );
  assert.equal(rows[0].stock, 0);
  assert.equal(rows[0].priceBeforeDiscount, 200000);
  assert.equal(rows[1].stock, undefined);
  assert.equal(rows[1].inStock, undefined);
});

test('stockTargets: a single-option tier is an optional click', () => {
  const item = {
    item_id: 1,
    shop_id: 1,
    title: 't',
    tier_variations: [{ name: 'Colour', options: ['Red'] }],
    models: [{ model_id: 1, name: 'Red', price: 1, extinfo: { tier_index: [0] } }],
  } as unknown as PdpItem;
  assert.deepEqual(stockTargets(item), [
    { name: 'Red', labels: [{ label: 'Red', optional: true }] },
  ]);
});

