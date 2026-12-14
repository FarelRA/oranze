import assert from 'node:assert/strict';
import { test } from 'node:test';
import { McpClient, ROUTES } from './harness.js';

test('tool flows over a fake browser, through the daemon', { timeout: 180000 }, async () => {
  const client = new McpClient({
    FAKE_ROUTES_JSON: JSON.stringify(ROUTES),
    FAKE_COOKIES_JSON: JSON.stringify([{ name: 'SPC_U', value: '123456' }]),
    FAKE_BUTTONS_JSON: JSON.stringify([
      { text: 'Favorite (6,3k)' },
      { text: 'Follow' },
      { text: 'Add to Cart' },
      { text: 'Black' },
      { text: 'White' },
      { text: 'Grey' },
      { ariaLabel: 'Increase', actionType: 1 },
      { ariaLabel: 'Decrease' },
      { text: 'Delete', actionType: 2 },
      { text: 'Claim' },
      { text: 'Claim' },
      { text: 'Use' },
      { text: 'Checkout' },
    ]),
  });
  try {
    await client.init();
    const list = await client.call('tools/list', {});
    const tools = list.result.tools as Array<{ name: string; outputSchema?: unknown }>;
    assert.equal(tools.length, 27);
    assert.equal(tools.filter((t) => t.outputSchema).length, 27);

    const search = await client.toolsCall('search_products', { query: 'mouse' });
    assert.equal(search.isError, undefined);
    assert.equal(search.structuredContent.results[0].itemId, '111');
    assert.equal(search.structuredContent.results[0].discountPercent, 38);
    assert.equal(search.structuredContent.results[0].officialShop, true);
    assert.ok(search.content[0].text.includes('shop 222 · item 111'));

    const detail = await client.toolsCall('get_product_detail', { shopId: '222', itemId: '111' });
    assert.equal(detail.structuredContent.title, 'Mouse Wireless');
    assert.equal(detail.structuredContent.location, 'Jakarta');
    assert.ok(!detail.content[0].text.includes('truncated here'));
    assert.ok(detail.structuredContent.description.length > 400, 'full description in structured output');

    const variants = await client.toolsCall('get_product_variants', { shopId: '222', itemId: '111' });
    assert.equal(variants.structuredContent.variants[0].modelId, '1');
    assert.equal(variants.structuredContent.variants.length, 3);
    assert.equal(variants.structuredContent.variants[1].inStock, false);
    assert.equal(variants.structuredContent.variants[2].preOrder, true);
    assert.ok(variants.content[0].text.includes('to Rp400.000'));

    const reviews = await client.toolsCall('get_product_reviews', { shopId: '222', itemId: '111' });
    assert.equal(reviews.structuredContent.product.title, 'Mouse Wireless');
    assert.deepEqual(reviews.structuredContent.reviews[0].images, ['https://img/1.jpg']);
    assert.ok(reviews.structuredContent.summary.byStar[0].percent > 0);

    const categories = await client.toolsCall('get_categories', {});
    assert.equal(categories.structuredContent.categories[0].id, '1');
    const browse = await client.toolsCall('browse_category', { categoryId: '1', limit: 1 });
    assert.equal(browse.structuredContent.results[0].itemId, '111');

    const recs = await client.toolsCall('get_recommendations', { shopId: '222', itemId: '111', limit: 1 });
    assert.equal(recs.structuredContent.results[0].itemId, '999');

    const shopInfo = await client.toolsCall('get_shop_info', { shopId: '222' });
    assert.equal(shopInfo.isError, undefined, JSON.stringify(shopInfo));
    assert.deepEqual(shopInfo.structuredContent.badges, ['Shopee Mall']);
    const shopSearch = await client.toolsCall('search_shops', { query: 'logi' });
    assert.equal(shopSearch.structuredContent.shops[0].shopId, '222');
    const shopProducts = await client.toolsCall('get_shop_products', { shopId: '222' });
    assert.equal(shopProducts.structuredContent.results[0].itemId, '111');

    const flash = await client.toolsCall('get_flash_sale', { limit: 1 });
    assert.equal(flash.structuredContent.deals[0].claimed, 95);

    const cart = await client.toolsCall('get_cart', {});
    assert.equal(cart.structuredContent.shops[0].items[0].ticked, true);
    assert.equal(cart.structuredContent.subtotal, 100);

    const liked = await client.toolsCall('like_product', { shopId: '222', itemId: '111', like: true });
    assert.equal(liked.structuredContent.changed, true);
    assert.equal(liked.structuredContent.liked, true);
    const followed = await client.toolsCall('follow_shop', { shopId: '222', follow: true });
    assert.equal(followed.structuredContent.changed, true);
    const claimed = await client.toolsCall('claim_shop_voucher', { shopId: '222', voucherCode: 'SVC1' });
    assert.equal(claimed.structuredContent.status, 'claimed');
    const added = await client.toolsCall('add_to_cart', {
      shopId: '222',
      itemId: '111',
      modelId: '1',
      quantity: 2,
    });
    assert.equal(added.structuredContent.recordedModelId, '1');
    assert.equal(added.structuredContent.lineTotal, 609840);

    const soldOut = await client.toolsCall('add_to_cart', {
      shopId: '222',
      itemId: '111',
      modelId: '2',
      quantity: 1,
    });
    assert.equal(soldOut.isError, undefined, JSON.stringify(soldOut));
    assert.equal(soldOut.structuredContent.quantity, 0, 'nothing was added');
    assert.ok(soldOut.content[0].text.includes('out of stock'));
    assert.ok(soldOut.content[0].text.includes('Black'), 'in-stock alternatives are listed');

    const grey = await client.toolsCall('add_to_cart', {
      shopId: '222',
      itemId: '111',
      modelId: '3',
      quantity: 1,
    });
    assert.equal(grey.isError, undefined, JSON.stringify(grey));
    assert.equal(grey.structuredContent.variant, 'Grey');
    assert.equal(grey.structuredContent.lineTotal, 350000);

    const unliked = await client.toolsCall('like_product', { shopId: '222', itemId: '111', like: false });
    assert.equal(unliked.structuredContent.changed, false);
    const unfollowed = await client.toolsCall('follow_shop', { shopId: '222', follow: false });
    assert.equal(unfollowed.structuredContent.changed, false);

    const stock = await client.toolsCall('get_product_variants', {
      shopId: '222',
      itemId: '111',
      includeStock: true,
      match: 'Black',
    });
    assert.equal(stock.structuredContent.variants[0].stock, 10);
    const stockMiss = await client.toolsCall('get_product_variants', {
      shopId: '222',
      itemId: '111',
      includeStock: true,
      match: 'Nope',
    });
    assert.equal(stockMiss.structuredContent.variants[0].stock, null);
    assert.ok(stockMiss.content[0].text.includes('No variant name contains "Nope"'));

    const cartUp = await client.toolsCall('update_cart_item', { itemId: '111', modelId: '1', quantity: 3 });
    assert.equal(cartUp.structuredContent.appliedQuantity, 3);
    assert.equal(cartUp.structuredContent.changed, true);
    const cartSame = await client.toolsCall('update_cart_item', { itemId: '111', modelId: '1', quantity: 2 });
    assert.equal(cartSame.structuredContent.changed, false);
    const cartFar = await client.toolsCall('update_cart_item', { itemId: '111', modelId: '1', quantity: 25 });
    assert.equal(cartFar.isError, undefined, JSON.stringify(cartFar));
    assert.equal(cartFar.structuredContent.appliedQuantity, 25, 'quantity changes are uncapped');
    const cartDel = await client.toolsCall('update_cart_item', { itemId: '111', modelId: '1', quantity: 0 });
    assert.equal(cartDel.structuredContent.removed, true);

    const shopVouchers = await client.toolsCall('get_shop_vouchers', { shopId: '222' });
    assert.equal(shopVouchers.structuredContent.vouchers.length, 3);
    assert.equal(shopVouchers.structuredContent.vouchers[1].claimed, true);
    const claimedAgain = await client.toolsCall('claim_shop_voucher', { shopId: '222', voucherCode: 'SVC2' });
    assert.equal(claimedAgain.structuredContent.status, 'already_claimed');
    const notClaimable = await client.toolsCall('claim_shop_voucher', { shopId: '222', voucherCode: 'SVC3' });
    assert.equal(notClaimable.structuredContent.status, 'not_claimable');
    const unknownCode = await client.toolsCall('claim_shop_voucher', { shopId: '222', voucherCode: 'NOPE1' });
    assert.equal(unknownCode.isError, undefined, JSON.stringify(unknownCode));
    assert.equal(unknownCode.structuredContent.status, 'not_found');
    assert.ok(unknownCode.content[0].text.includes('SVC1'), 'available codes are listed');

    const preview = await client.toolsCall('preview_checkout', {
      items: [{ shopId: '222', itemId: '111', modelId: '1' }],
    });
    assert.equal(preview.isError, undefined, JSON.stringify(preview));
    assert.equal(preview.structuredContent.restored, true);
    assert.equal(preview.structuredContent.totalPayable, 10900000);
    assert.equal(preview.structuredContent.shops[0].shippingFee, 900000);
    assert.ok(preview.content[0].text.includes('Total payable'));

    const orders = await client.toolsCall('get_orders', { limit: 1 });
    assert.equal(orders.structuredContent.orders[0].orderId, '999');
    const orderDetail = await client.toolsCall('get_order_detail', { orderId: '999' });
    assert.equal(orderDetail.structuredContent.totalPaid, 304920);
    assert.equal(orderDetail.structuredContent.subtotal, 300000);

    const vouchers = await client.toolsCall('get_my_vouchers', {});
    assert.equal(vouchers.structuredContent.vouchers[0].code, 'SVC1');
    const coins = await client.toolsCall('get_coins', {});
    assert.equal(coins.structuredContent.balance, 5000);
    const notifs = await client.toolsCall('get_notifications', { category: 'order' });
    assert.equal(notifs.structuredContent.notifications[0].orderId, '999');
    assert.ok(notifs.structuredContent.notifications[0].orderUrl.includes('/user/purchase/order/999'));

    const suggest = await client.toolsCall('get_search_suggestions', { query: 'mouse' });
    assert.deepEqual(suggest.structuredContent.suggestions, ['mouse wireless']);
    const trending = await client.toolsCall('get_search_suggestions', {});
    assert.deepEqual(trending.structuredContent.suggestions, ['mouse']);

    const status = await client.toolsCall('check_login_status', {});
    assert.deepEqual(status.structuredContent, { loggedIn: true, domain: 'shopee.co.id' });
  } finally {
    await client.close();
  }
});

test('preview_checkout ticks an unticked line and restores it', { timeout: 180000 }, async () => {
  const untickedCart = {
    data: {
      cart_blocks: [
        {
          shops: [{ shopid: 222, shopname: 'Logi' }],
          items: [
            {
              itemid: 111,
              shopid: 222,
              modelid: 1,
              name: 'Mouse',
              model_name: 'Black',
              price: 5000000,
              quantity: 2,
              checkout: false,
            },
          ],
        },
      ],
    },
  };
  const routes = ROUTES.map((r) =>
    r.url.includes('cart/get') ? { ...r, json: untickedCart } : r,
  );
  const client = new McpClient({
    FAKE_ROUTES_JSON: JSON.stringify(routes),
    FAKE_COOKIES_JSON: JSON.stringify([{ name: 'SPC_U', value: '123456' }]),
    FAKE_BUTTONS_JSON: JSON.stringify([{ text: 'Checkout' }]),
  });
  try {
    await client.init();
    const preview = await client.toolsCall('preview_checkout', {
      items: [{ shopId: '222', itemId: '111', modelId: '1' }],
    });
    assert.equal(preview.isError, undefined, JSON.stringify(preview));
    assert.equal(preview.structuredContent.restored, true);
    assert.equal(preview.structuredContent.totalPayable, 10900000);
  } finally {
    await client.close();
  }
});
