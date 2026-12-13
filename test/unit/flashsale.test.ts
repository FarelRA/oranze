import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectFlashItems, flashStockText } from '../../src/tools/flashsale.js';

test('collectFlashItems: merges batches and drops duplicates and other calls', () => {
  const batch = (ids: number[]) => ({
    url: 'https://shopee.co.id/api/v4/flash_sale/flash_sale_batch_get_items',
    postData: '',
    json: {
      data: { items: ids.map((id) => ({ itemid: id, shopid: 1, name: `#${id}`, price: 1 })) },
    },
  });
  const items = collectFlashItems([
    batch([1, 2]),
    { url: 'https://shopee.co.id/api/v4/flash_sale/get_all_sessions', postData: '', json: {} },
    batch([2, 3]),
  ]);
  assert.deepEqual(
    items.map((i) => i.itemid),
    [1, 2, 3],
  );
});

test('flashStockText: claimed vs. allocated, and sold out', () => {
  const base = { itemid: 1, shopid: 1, name: 'x', price: 1 };
  assert.equal(flashStockText({ ...base, stock: 593, flash_sale_stock: 600 }), '📦 7/600 claimed');
  assert.equal(
    flashStockText({ ...base, stock: 0, flash_sale_stock: 600 }),
    '🔥 Sold out (📦 600/600 claimed)',
  );
  assert.equal(flashStockText(base), '');
});
