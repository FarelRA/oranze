import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import type { CollectedResponse } from '../../src/browser/capture.js';
import type { CartItem } from '../../src/tools/cart/types.js';
import {
  assertOffCheckout,
  isPath,
  lineKey,
  restoreSelection,
  restoreTicks,
  selectionUpdates,
} from '../../src/tools/checkout/ticks.js';
import { cartLine } from '../helpers/fixtures.js';

test('lineKey: model id falls back to 0 when absent', () => {
  assert.equal(lineKey(cartLine({ shopid: 222, itemid: 111, modelid: 1 })), '222/111/1');
  const noModel = cartLine({ shopid: 222, itemid: 111 });
  delete (noModel as { modelid?: number }).modelid;
  assert.equal(lineKey(noModel), '222/111/0');
});

test('isPath: matches the trailing path only', () => {
  const got = (url: string): CollectedResponse => ({ url, postData: '', json: {} });
  assert.equal(isPath('/cart/get')(got('https://shopee.co.id/api/v4/cart/get?x=1')), true);
  assert.equal(isPath('/cart/get')(got('https://shopee.co.id/api/v4/cart/get_all')), false);
  assert.equal(isPath('/checkout/get')(got('https://shopee.co.id/api/v4/cart/get')), false);
});

test('assertOffCheckout: refuses clicks on the checkout page', () => {
  assert.throws(
    () =>
      assertOffCheckout({ url: () => 'https://shopee.co.id/checkout' } as unknown as Page),
    /Refusing to click/,
  );
  assert.doesNotThrow(() =>
    assertOffCheckout({ url: () => 'https://shopee.co.id/cart' } as unknown as Page),
  );
});

test('selectionUpdates: counts only accepted updates landing in the wanted state', () => {
  const line = cartLine({ shopid: 222, itemid: 111, modelid: 1 });
  const update = (postData: string, json: unknown = { error: 0 }): CollectedResponse => ({
    url: 'https://shopee.co.id/api/v4/cart/update',
    postData,
    json,
  });
  const got: CollectedResponse[] = [
    update('{"itemid":111,"modelid":1,"action_type":4,"checkout":true}'),
    update('{"itemid":111,"modelid":1,"action_type":4,"checkout":false}'),
    update('{"itemid":111,"modelid":1,"action_type":4}'),
    update('{"itemid":111,"modelid":1,"action_type":4,"checkout":true}', { error: 1 }),
    update('{"itemid":999,"modelid":1,"action_type":4,"checkout":true}'),
    update('not json'),
    { url: 'https://shopee.co.id/api/v4/cart/get', postData: '{"action_type":4}', json: {} },
  ];
  assert.equal(selectionUpdates(got, line, true), 2);
  assert.equal(selectionUpdates(got, line, false), 2);
});

test('restoreTicks: gives up when reads never agree or toggles keep failing', async () => {
  const line = cartLine({ shopid: 222, itemid: 111, modelid: 1, checkout: false });
  const ticked = new Set<string>();
  assert.equal(
    await restoreTicks(
      async () => undefined,
      async () => true,
      ticked,
    ),
    false,
  );
  let toggles = 0;
  assert.equal(
    await restoreTicks(
      async () => [line],
      async () => {
        toggles += 1;
        return false;
      },
      new Set([lineKey(line)]),
    ),
    false,
  );
  assert.equal(toggles, 2);
  let reads = 0;
  assert.equal(
    await restoreTicks(
      async () => (++reads === 1 ? [line] : [{ ...line, checkout: true }]),
      async () => true,
      new Set([lineKey(line)]),
    ),
    true,
  );
});

function fakeCartPage(got: CollectedResponse[], carts: CartItem[][]): Page {
  let gotoCount = 0;
  const checkbox = {
    disabled: false,
    click: () => {
      got.push({
        url: 'https://shopee.co.id/api/v4/cart/update',
        postData: '{"itemid":111,"modelid":1,"action_type":4,"checkout":true}',
        json: { error: 0 },
      });
    },
  };
  const row = {
    querySelector: (sel: string) => (sel.includes('checkbox') ? checkbox : null),
    querySelectorAll: (sel: string) =>
      sel.includes('checkbox') ? [checkbox] : [],
  };
  const anchor = {
    getAttribute: (n: string) => (n === 'href' ? 'https://shopee.co.id/x-i.222.111' : null),
    parentElement: row,
  };
  const page = {
    url: () => 'https://shopee.co.id/cart',
    goto: async () => {
      const lines = carts[Math.min(gotoCount++, carts.length - 1)];
      got.push({
        url: 'https://shopee.co.id/api/v4/cart/get',
        postData: '',
        json: { data: { cart_blocks: [{ items: lines }] } },
      });
    },
    evaluate: async (fn: (arg: unknown) => unknown, arg: unknown) => {
      const prev = (globalThis as { document?: unknown }).document;
      (globalThis as { document?: unknown }).document = {
        body: row,
        querySelectorAll: (sel: string) => (sel === 'a' ? [anchor] : []),
      };
      try {
        return fn(arg);
      } finally {
        (globalThis as { document?: unknown }).document = prev;
      }
    },
  };
  return page as unknown as Page;
}

test('restoreSelection: puts ticks back through the cart page checkbox', async () => {
  const unticked = cartLine({ shopid: 222, itemid: 111, modelid: 1, checkout: false });
  const tickedLine = { ...unticked, checkout: true };
  const wanted = new Set([lineKey(unticked)]);

  const gotOk: CollectedResponse[] = [];
  assert.equal(await restoreSelection(fakeCartPage(gotOk, [[unticked], [tickedLine]]), gotOk, wanted), '');

  const gotSame: CollectedResponse[] = [];
  assert.equal(
    await restoreSelection(fakeCartPage(gotSame, [[tickedLine]]), gotSame, wanted),
    '',
  );

  const gotStuck: CollectedResponse[] = [];
  const note = await restoreSelection(
    fakeCartPage(gotStuck, [[unticked], [unticked], [unticked]]),
    gotStuck,
    wanted,
  );
  assert.ok(note.includes('Could not confirm'));
});
