import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseProductRef, parseProductUrl, requireProductIds } from '../../src/tools/shared.js';
import { ToolError } from '../../src/utils/errors.js';

test('parseProductUrl: parses /product/<shopid>/<itemid> form', () => {
  assert.deepEqual(parseProductUrl('https://shopee.co.id/product/78730497/47060432055'), {
    shopId: '78730497',
    itemId: '47060432055',
  });
});

test('parseProductUrl: parses "-i.<shopid>.<itemid>" slug form', () => {
  assert.deepEqual(
    parseProductUrl('https://shopee.co.id/Some-Product-Name-i.78730497.47060432055'),
    { shopId: '78730497', itemId: '47060432055' },
  );
});

test('parseProductUrl: returns null for an unrelated URL', () => {
  assert.equal(parseProductUrl('https://shopee.co.id/'), null);
});

// cache

test('requireProductIds: both ids win over a URL; a lone id is rejected even with one', () => {
  const url = 'https://shopee.co.id/product/3/4';
  assert.deepEqual(requireProductIds({ shopId: '1', itemId: '2', url }), {
    shopId: '1',
    itemId: '2',
  });
  assert.deepEqual(requireProductIds({ url }), { shopId: '3', itemId: '4' });
  assert.throws(() => requireProductIds({ itemId: '2', url }), ToolError);
  assert.throws(() => requireProductIds({ shopId: '1', url }), ToolError);
});

test('requireProductIds: rejects input that identifies no product', () => {
  assert.throws(() => requireProductIds({}), ToolError);
  assert.throws(() => requireProductIds({ shopId: '1' }), ToolError);
  assert.throws(() => requireProductIds({ url: 'https://shopee.co.id/flash_sale' }), ToolError);
});

test('parseProductRef: a "shopId/itemId" pair or any product URL', () => {
  const ids = { shopId: '78730497', itemId: '47060432055' };
  assert.deepEqual(parseProductRef('78730497/47060432055'), ids);
  assert.deepEqual(parseProductRef(' 78730497 . 47060432055 '), ids);
  assert.deepEqual(parseProductRef('https://shopee.co.id/product/78730497/47060432055'), ids);
  assert.deepEqual(parseProductRef('https://shopee.co.id/Mouse-i.78730497.47060432055?sp=1'), ids);
  assert.equal(parseProductRef('47060432055'), null);
  assert.equal(parseProductRef('mouse wireless'), null);
});

import { fuzzyMatch, normText } from '../../src/tools/shared.js';

test('fuzzyMatch: exact, containment, typo and no-match cases', () => {
  assert.equal(fuzzyMatch('jakarta selatan', ['DKI Jakarta', 'Jakarta Selatan', 'Bandung']), 'Jakarta Selatan');
  assert.equal(fuzzyMatch('  JAKARTA   Selatan ', ['Jakarta Selatan']), 'Jakarta Selatan');
  assert.equal(fuzzyMatch('jakarta', ['DKI Jakarta']), 'DKI Jakarta');
  assert.equal(fuzzyMatch('jakarata', ['Jakarta']), 'Jakarta', 'small typo still matches');
  assert.equal(fuzzyMatch('atlantis', ['Jakarta', 'Bandung']), null);
  assert.equal(fuzzyMatch('', ['Jakarta']), null);
  assert.equal(normText('  Kota—Jakarta!! '), 'kota jakarta');
});
