import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatOrderDetail } from '../../src/tools/account/detail.js';
import type { OrderDetail } from '../../src/tools/account/detail.js';
import {
  decodeNotificationText,
  formatNotification,
} from '../../src/tools/account/notifications.js';
import { collectOrders, formatOrder, humanizeLabel } from '../../src/tools/account/orders.js';
import { voucherBenefit } from '../../src/tools/account/vouchers.js';
import { fakeOrder } from '../helpers/fixtures.js';

test('humanizeLabel: turns Shopee translation keys into words', () => {
  assert.equal(humanizeLabel('label_order_completed'), 'Order completed');
  assert.equal(humanizeLabel('label_cancelled'), 'Cancelled');
  assert.equal(humanizeLabel(undefined), 'Unknown');
});

test('collectOrders: reads both list shapes and de-duplicates across pages', () => {
  const orders = collectOrders([
    {
      url: 'x/get_all_order_and_checkout_list',
      postData: '',
      json: {
        new_data: {
          order_or_checkout_data: [
            { order_list_detail: fakeOrder(1) },
            { order_list_detail: fakeOrder(2) },
          ],
        },
      },
    },
    {
      url: 'x/get_order_list',
      postData: '',
      json: { data: { details_list: [fakeOrder(2), fakeOrder(3)] } },
    },
  ]);
  assert.deepEqual(
    orders.map((o) => o.info_card?.order_id),
    [1, 2, 3],
  );
});

test('formatOrder: status, shop, items and total', () => {
  const out = formatOrder(fakeOrder(7), 1);
  assert.ok(out.startsWith('1. **Order `7`** · Completed'));
  assert.ok(out.includes('🏪 iconcomp'));
  assert.ok(out.includes('• NVME 256GB (Hitam) × 1 · Rp650.000'));
  assert.ok(out.includes('💰 Total: Rp589.000'));
});

test('formatOrderDetail: timeline and tracking, never the address or phone', () => {
  const detail = {
    status: { status_label: { text: 'label_order_completed' } },
    pc_shipping: {
      fulfilment_carrier: { text: 'Anteraja Sameday' },
      forder_shipping_info_list: [
        {
          tracking_number: 'TRK1',
          tracking_info_list: [{ ctime: 1788430222, description: 'Delivered.' }],
        },
      ],
    },
    info_card: { final_total: 58900000000, currency: 'IDR', parcel_cards: [] },
    payment_method: { payment_channel_name: { text: 'QRIS' } },
    pc_processing_info: {
      order_sn: 'SN1',
      create_time: 1788399955,
      complete_time: 1788630439,
      is_rated: false,
    },
    address: {
      shipping_name: 'Secret Name',
      shipping_phone: '628000',
      shipping_address: 'Jalan Rahasia 1',
    },
  };
  const out = formatOrderDetail('9', detail as Parameters<typeof formatOrderDetail>[1]);
  assert.ok(out.includes('Order completed'));
  assert.ok(out.includes('Courier: Anteraja Sameday'));
  assert.ok(out.includes('Tracking no.: TRK1'));
  assert.ok(out.includes('💳 Payment: QRIS'));
  assert.ok(out.includes('Ordered:'));
  for (const secret of ['Secret Name', '628000', 'Jalan Rahasia']) {
    assert.ok(!out.includes(secret), `leaked ${secret}`);
  }
});

test('voucherBenefit: fixed, percentage with cap, and coin cashback', () => {
  assert.equal(voucherBenefit({ discount_value: 1000000000 }, 'IDR'), 'Rp10.000 off');
  assert.equal(
    voucherBenefit({ discount_percentage: 8, discount_cap: 100000000000 }, 'IDR'),
    '8% off (max Rp1.000.000)',
  );
  assert.equal(
    voucherBenefit({ reward_percentage: 10, reward_cap: 2500000 }, 'IDR'),
    '10% coins cashback (max 25 coins)',
  );
});

test('decodeNotificationText: hex UTF-8 with HTML stripped; plain text passes through', () => {
  const hex = Buffer.from('Toko <b>Blue</b> 👉', 'utf8').toString('hex');
  assert.equal(decodeNotificationText(hex), 'Toko Blue 👉');
  assert.equal(decodeNotificationText('Plain title'), 'Plain title');
  assert.equal(decodeNotificationText(undefined), '');
});

test('formatNotification: title, time, order link and body', () => {
  const out = formatNotification(
    {
      title: Buffer.from('Confirm Receipt').toString('hex'),
      content: Buffer.from('Rate your items').toString('hex'),
      createtime: 1790679600,
      id_info: { orderid: 243739605230995 },
    },
    2,
  );
  assert.ok(out.startsWith('2. **Confirm Receipt** ('));
  assert.ok(out.includes('order `243739605230995`'));
  assert.ok(out.endsWith('Rate your items'));
});

test('formatOrderDetail: distinct subtotal and every tracking event', () => {
  const text = formatOrderDetail('42', {
    status: { status_label: { text: 'label_completed' } },
    info_card: {
      final_total: 1000000000,
      subtotal: 900000000,
      currency: 'IDR',
      parcel_cards: [],
    },
    pc_shipping: {
      forder_shipping_info_list: [
        {
          tracking_number: 'T1',
          tracking_info_list: Array.from({ length: 8 }, (_, i) => ({
            ctime: 1790679600 + i,
            description: `Event ${i}`,
          })),
        },
      ],
    },
  } as unknown as OrderDetail);
  assert.ok(text.includes('Subtotal: Rp9.000'));
  assert.ok(text.includes('Event 7'), 'the eighth tracking event is shown, not clipped');
  assert.ok(!text.includes('more tracking events'));
});

test('formatNotification: order ids carry a deep link', () => {
  const out = formatNotification(
    {
      title: Buffer.from('Shipped').toString('hex'),
      content: Buffer.from('On its way').toString('hex'),
      createtime: 1790679600,
      id_info: { orderid: 777 },
    },
    1,
  );
  assert.ok(out.includes('🔗 https://shopee.co.id/user/purchase/order/777'));
});

