import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkoutPreviewFrom, formatCheckoutPreview } from '../../src/tools/checkout/preview.js';
import type { CheckoutGetResponse } from '../../src/tools/checkout/preview.js';
import {
  lineKey,
  linesToPreview,
  restoreTicks,
  selectionUpdates,
  togglesFor,
} from '../../src/tools/checkout/ticks.js';
import {
  briefs,
  cartLine,
  cartUpdate,
  fakeTickedCart,
  fixture,
  PERSONAL,
} from '../helpers/fixtures.js';

test('linesToPreview: picks the asked-for lines and refuses anything not in the cart', () => {
  const hub = cartLine({ itemid: 1, shopid: 10, modelid: 100, name: 'Hub' });
  const red = cartLine({ itemid: 2, shopid: 20, modelid: 200, name: 'Shirt', model_name: 'Red' });
  const blue = cartLine({ itemid: 2, shopid: 20, modelid: 201, name: 'Shirt', model_name: 'Blue' });
  const lines = [hub, red, blue];
  assert.deepEqual(linesToPreview(lines, [{ shopId: '10', itemId: '1' }]), [hub]);
  assert.deepEqual(linesToPreview(lines, [{ shopId: '20', itemId: '2', modelId: '201' }]), [blue]);
  assert.throws(() => linesToPreview(lines, [{ shopId: '99', itemId: '1' }]), /not in your cart/);
  assert.throws(() => linesToPreview(lines, [{ shopId: '20', itemId: '2' }]), /2 variants/);
  assert.throws(() => linesToPreview(lines, 'selected'), /No cart lines are ticked/);
  assert.deepEqual(linesToPreview([hub, { ...red, checkout: true }], 'selected'), [
    { ...red, checkout: true },
  ]);
});

test('togglesFor: ticks the wanted lines and unticks the rest', () => {
  const a = cartLine({ itemid: 1, checkout: true });
  const b = cartLine({ itemid: 2, checkout: false });
  const c = cartLine({ itemid: 3, checkout: true });
  assert.deepEqual(togglesFor([a, b, c], new Set([lineKey(b), lineKey(c)])), [a, b]);
  assert.deepEqual(togglesFor([a, b, c], new Set([lineKey(a), lineKey(c)])), []);
});

test('checkoutPreviewFrom: totals, per-shop shipping, and the pre-ticked protection', () => {
  const p = checkoutPreviewFrom(fixture('checkout-get.json'));
  assert.equal(p.totalPayable, 40243000000);
  assert.equal(p.shops.length, 2);
  assert.equal(p.shops[0].name, 'UGREEN Official Store');
  assert.equal(p.shops[0].shippingFee, 350000000);
  assert.equal(p.shops[0].courier, 'Hemat Kargo');
  assert.equal(p.shops[0].deliveryDays, '2-3 days');
  assert.deepEqual(p.shops[0].items, [
    {
      name: 'UGREEN USB HUB Type C To USB 3.0 HDMI VGA, TF/SD Card, Ethernet, Audio',
      variant: '15495 5IN1',
      quantity: 1,
      price: 23900000000,
    },
  ]);
  assert.deepEqual(p.protection, { name: 'Proteksi Kerusakan +', amount: 243000000 });
  assert.equal(
    p.breakdown.reduce((sum, b) => sum + b.amount, 0),
    p.totalPayable,
  );
  assert.equal(p.coinsUsed, 0);
  assert.equal(p.voucher, null);
  assert.equal(p.canCheckout, true);
  const json = JSON.stringify(p);
  for (const s of PERSONAL) assert.ok(!json.includes(s), `preview data leaks "${s}"`);
});

test('formatCheckoutPreview: the figures, the protection flag, and nothing personal', () => {
  const out = formatCheckoutPreview(checkoutPreviewFrom(fixture('checkout-get.json')), 'IDR');
  assert.ok(out.includes('🏪 **UGREEN Official Store**'));
  assert.ok(out.includes('  🚚 Shipping (Hemat Kargo, 2-3 days): Rp3.500'));
  assert.ok(out.includes('  Merchandise subtotal: Rp389.000'));
  assert.ok(out.includes('  Service fee: Rp4.000'));
  assert.ok(out.includes('  Damage protection discount: -Rp270'));
  assert.ok(out.includes('**Total payable: Rp402.430**'));
  assert.ok(out.includes('pre-ticks damage protection ("Proteksi Kerusakan +", Rp2.430)'));
  assert.ok(out.includes('the total above includes it'));
  assert.ok(out.includes('Nothing was ordered or paid.'));
  for (const s of PERSONAL) assert.ok(!out.includes(s), `preview text leaks "${s}"`);
});

test('checkoutPreviewFrom: falls back to the named totals, reads coins and vouchers', () => {
  const p = checkoutPreviewFrom({
    checkout_price_data: {
      merchandise_subtotal: 1000000,
      shipping_subtotal: 0,
      total_payable: 900000,
    },
    promotion_data: {
      use_coins: true,
      coin_info: { coin_used: 50 },
      voucher_info: { voucher_code: 'HEMAT', discount_value: 150000000 },
    },
    can_checkout: false,
  });
  assert.deepEqual(p.breakdown, [{ label: 'Merchandise subtotal', amount: 1000000 }]);
  const out = formatCheckoutPreview(p, 'IDR');
  assert.ok(out.includes('🎟 Voucher applied (`HEMAT`): -Rp1.500'));
  assert.ok(out.includes('🪙 50 Shopee Coins applied'));
  assert.ok(out.includes('would not accept this order'));
  assert.ok(!out.includes('damage protection'));
});

test('selectionUpdates: a tick counts only for the line and the state asked for', () => {
  const line = cartLine({ itemid: 77, modelid: 5 });
  const got = [
    cartUpdate(
      briefs(
        4,
        { itemid: 77, modelid: 5, checkout: false },
        { itemid: 77, modelid: 6, checkout: true },
      ),
    ),
  ];
  assert.equal(selectionUpdates(got, line, true), 0);
  assert.equal(selectionUpdates(got, line, false), 1);
  assert.equal(selectionUpdates(got, cartLine({ itemid: 77, modelid: 6 }), true), 1);
});

test('restoreTicks: clicks the lines that differ, then reads the cart again to confirm', async () => {
  const a = cartLine({ itemid: 1, checkout: false });
  const b = cartLine({ itemid: 2, checkout: true });
  const cart = fakeTickedCart([a, b], true);
  assert.equal(await restoreTicks(cart.read, cart.toggle, new Set([lineKey(a)])), true);
  assert.deepEqual(cart.stats, { reads: 2, clicks: 2 });
  assert.deepEqual([a.checkout, b.checkout], [true, false]);

  const untouched = fakeTickedCart([a, b], true);
  assert.equal(await restoreTicks(untouched.read, untouched.toggle, new Set([lineKey(a)])), true);
  assert.deepEqual(untouched.stats, { reads: 1, clicks: 0 });
});

test('restoreTicks: a click Shopee acknowledged but that did not hold is not a restore', async () => {
  const a = cartLine({ itemid: 1, checkout: true });
  const cart = fakeTickedCart([a], false);
  assert.equal(await restoreTicks(cart.read, cart.toggle, new Set()), false);
  assert.equal(await restoreTicks(async () => undefined, cart.toggle, new Set()), false);
});

test('formatCheckoutPreview: line totals when quantity exceeds one', () => {
  const out = formatCheckoutPreview(
    {
      shops: [
        {
          name: 'S',
          items: [{ name: 'Mouse', variant: null, quantity: 2, price: 5000000 }],
          shippingFee: 0,
          courier: null,
          deliveryDays: null,
        },
      ],
      breakdown: [],
      protection: null,
      coinsUsed: 0,
      voucher: null,
      totalPayable: 1000000000,
      canCheckout: true,
    },
    'IDR',
  );
  assert.ok(out.includes('2 × Rp50 = Rp100'));
});

test('checkoutPreviewFrom: protection premium sums every selected insurance', () => {
  const p = checkoutPreviewFrom({
    checkout_price_data: { total_payable: 1000000000 },
    shoporders: [
      {
        items: [
          {
            name: 'A',
            insurances: [
              { name: 'Ins1', premium: 100000000, selected: true },
              { name: 'Ins2', premium: 200000000, selected: true },
              { name: 'Ins3', premium: 900000000, selected: false },
            ],
          },
        ],
      },
    ],
  } as unknown as CheckoutGetResponse);
  assert.equal(p.protection?.amount, 300000000);
});

