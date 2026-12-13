import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatShopVouchers, shopVouchersFrom } from '../../src/tools/actions/shop-vouchers.js';

test('shopVouchersFrom / formatShopVouchers: lists vouchers and marks claimed ones', () => {
  const tab = {
    data: {
      decoration: [
        { shop_voucher: null },
        {
          shop_voucher: {
            voucher_list: [
              {
                promotionid: 1,
                voucher_code: 'A',
                discount_value: 5390000000,
                min_spend: 53900000000,
              },
              {
                promotionid: 2,
                voucher_code: 'B',
                discount_value: 100000000,
                is_claimed_before: true,
              },
            ],
          },
        },
      ],
    },
  };
  const vouchers = shopVouchersFrom(tab);
  assert.equal(vouchers.length, 2);
  const out = formatShopVouchers('9', vouchers);
  assert.ok(out.includes('**Rp53.900 off** | code `A`'));
  assert.ok(out.includes('min. spend Rp539.000'));
  assert.ok(out.split('\n').find((l) => l.includes('code `B`')) !== undefined);
  assert.ok(out.includes('✅ claimed'));
  assert.ok(formatShopVouchers('9', []).includes('no claimable vouchers'));
});
