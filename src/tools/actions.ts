/**
 * Account actions: like a product, follow a shop, claim a shop voucher.
 *
 * Each one reads the current state from the page's own payload first and only
 * clicks when a change is needed, so repeating a call is harmless. Every click
 * is Shopee's own button; the tool then waits for the matching API response and
 * reports what Shopee confirmed.
 */
import { z } from 'zod';
import { collectedJson, oranzeCapture, oranzeCaptureAll, oranzeUrl } from '../api/client.js';
import type { ShopBaseResponse } from '../api/types/shop.js';
import { waitForCollected } from '../browser/capture.js';
import { BASE_URL } from '../browser/config.js';
import { ToolError } from '../utils/errors.js';
import { amount } from '../utils/format.js';
import { voucherBenefit } from './account/vouchers.js';
import {
  formatShopVouchers,
  shopVouchersFrom,
  VOUCHER_BUTTON,
  VOUCHER_CLAIM,
} from './actions/shop-vouchers.js';
import type { ShopTabResponse } from './actions/shop-vouchers.js';
import { find, succeeded, toggleViaButton, WRITE } from './actions/toggle.js';
import { defineTool, fuzzyMatch, numericId, productArgs, requireProductIds } from './shared.js';


export function registerActionTools(): void {
  defineTool(
    'like_product',
    {
      description:
        'Like (favourite) or unlike a product by clicking the heart ' +
        'button on its page. Does nothing if the product is already in the requested state.',
      inputSchema: {
        ...productArgs,
        like: z.boolean().default(true).describe('true to like, false to unlike (default: true)'),
      },
      outputSchema: {
        product: z.object({ shopId: z.string(), itemId: z.string(), url: z.string() }),
        liked: z.boolean(),
        changed: z.boolean(),
      },
      annotations: WRITE,
    },
    async ({ like, ...product }) => {
      const ids = requireProductIds(product);
      const { changed } = await toggleViaButton<{
        data?: { product_review?: { liked?: boolean } };
      }>(oranzeUrl(`/product/${ids.shopId}/${ids.itemId}`), {
        stateApi: 'pdp/get_pc',
        actionApi: like ? 'pages/like_items' : 'pages/unlike_items',
        // The heart button reads "Favorite (6,3k)" / "Favorit (…)" / "喜歡 (…)".
        button:
          '^(favorite|favorit|favoritar|disukai|suka|yêu thích|ถูกใจ|ชื่นชอบ|喜歡|喜欢)\\s*\\(',
        isOn: (pdp) => pdp.data?.product_review?.liked,
        want: like,
        words: { page: 'product', button: 'like', action: like ? 'like' : 'unlike' },
      });
      const link = `🔗 ${BASE_URL}/product/${ids.shopId}/${ids.itemId}`;
      return {
        text: changed
          ? `${like ? '❤️ Liked' : '🤍 Unliked'} the product.\n${link}`
          : `ℹ️ Already ${like ? 'liked' : 'not liked'}. Nothing was changed.\n${link}`,
        data: {
          product: {
            shopId: ids.shopId,
            itemId: ids.itemId,
            url: `${BASE_URL}/product/${ids.shopId}/${ids.itemId}`,
          },
          liked: like,
          changed,
        },
      };
    },
  );

  defineTool(
    'follow_shop',
    {
      description:
        'Follow or unfollow a shop by clicking the Follow button on its ' +
        'page. Does nothing if the shop is already in the requested state.',
      inputSchema: {
        shopId: numericId('Numeric shop ID (from search_products or search_shops)'),
        follow: z
          .boolean()
          .default(true)
          .describe('true to follow, false to unfollow (default: true)'),
      },
      outputSchema: {
        shop: z.object({ shopId: z.string(), name: z.string(), url: z.string() }),
        following: z.boolean(),
        changed: z.boolean(),
      },
      annotations: WRITE,
    },
    async ({ shopId, follow }) => {
      const { changed, payload } = await toggleViaButton<
        ShopBaseResponse & { data?: { followed?: boolean } }
      >(oranzeUrl(`/shop/${shopId}`), {
        stateApi: 'shop/get_shop_base_v2',
        actionApi: follow ? 'shop/follow' : 'shop/unfollow',
        // Follow ⇄ Following ("Ikuti" ⇄ "Mengikuti", "關注" ⇄ "已關注").
        button: follow
          ? '^(follow|ikuti|seguir|theo dõi|ติดตาม|關注|关注)$'
          : '^(following|mengikuti|seguindo|đang theo dõi|กำลังติดตาม|已關注|已关注)$',
        isOn: (shop) => shop.data?.followed,
        want: follow,
        words: { page: 'shop', button: 'Follow', action: follow ? 'follow' : 'unfollow' },
      });
      const name = payload.data?.name || `shop ${shopId}`;
      return {
        text: changed
          ? `${follow ? '➕ Now following' : '➖ Unfollowed'} ${name}.\n🔗 ${BASE_URL}/shop/${shopId}`
          : `ℹ️ Already ${follow ? 'following' : 'not following'} ${name}. Nothing was changed.`,
        data: {
          shop: { shopId, name, url: `${BASE_URL}/shop/${shopId}` },
          following: follow,
          changed,
        },
      };
    },
  );

  defineTool(
    'get_shop_vouchers',
    {
      description:
        'The vouchers a shop is currently giving away: benefit, minimum spend, expiry, ' +
        'code, and whether you have already claimed each one. Claim one with claim_shop_voucher.',
      inputSchema: { shopId: numericId('Numeric shop ID (from search_products or search_shops)') },
      outputSchema: {
        shopId: z.string(),
        vouchers: z.array(
          z.object({
            code: z.string(),
            benefit: z.string(),
            minSpend: z.number().nullable(),
            expiresAt: z.string().nullable(),
            percentUsed: z.number().nullable(),
            claimed: z.boolean(),
          }),
        ),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ shopId }) => {
      const tab = await oranzeCapture<ShopTabResponse>(
        oranzeUrl(`/shop/${shopId}`),
        'shop/get_shop_tab',
      );
      const vouchers = shopVouchersFrom(tab);
      return {
        text: formatShopVouchers(shopId, vouchers),
        data: {
          shopId,
          vouchers: vouchers.map((v) => ({
            code: v.voucher_code,
            benefit: voucherBenefit(v),
            minSpend: amount(v.min_spend),
            expiresAt: v.end_time ? new Date(v.end_time * 1000).toISOString() : null,
            percentUsed: v.percentage_used ?? null,
            claimed: Boolean(v.is_claimed_before),
          })),
        },
      };
    },
  );

  defineTool(
    'claim_shop_voucher',
    {
      description:
        "Claim (save) one of a shop's vouchers into your voucher " +
        'wallet by clicking the Claim button on the shop page. Get the code from get_shop_vouchers. ' +
        'A claim cannot be undone.',
      inputSchema: {
        shopId: numericId('Numeric shop ID (from search_products or search_shops)'),
        voucherCode: z.string().min(1).describe('Voucher code from get_shop_vouchers'),
      },
      outputSchema: {
        shopId: z.string(),
        code: z.string(),
        benefit: z.string(),
        status: z.enum(['claimed', 'already_claimed', 'not_claimable', 'saved_wrong_code', 'not_found']),
        savedCode: z.string().nullable(),
        url: z.string(),
      },
      annotations: WRITE,
    },
    ({ shopId, voucherCode }) =>
      oranzeCaptureAll(oranzeUrl(`/shop/${shopId}`), {
        apiMatches: ['shop/get_shop_tab', 'voucher_wallet/save_voucher'],
        interact: async (page, c) => {
          const tab = await collectedJson<ShopTabResponse>(c, 'get_shop_tab', {
            timeoutMs: 30000,
            orThrow: new ToolError('Could not read the shop page. Nothing was claimed.'),
          });
          const vouchers = shopVouchersFrom(tab);
          const index = vouchers.findIndex((v) => v.voucher_code === voucherCode);
          if (index < 0) {
            const close = fuzzyMatch(voucherCode, vouchers.map((v) => v.voucher_code));
            return {
              text:
                `ℹ️ Shop ${shopId} has no voucher \`${voucherCode}\` right now. Nothing was claimed. ` +
                `Available codes: ${vouchers.map((v) => v.voucher_code).join(', ') || 'none'}.` +
                (close ? ` Closest match: ${close}.` : ''),
              data: {
                shopId,
                code: voucherCode,
                benefit: '',
                status: 'not_found' as const,
                savedCode: null,
                url: `${BASE_URL}/shop/${shopId}`,
              },
            };
          }
          const target = vouchers[index];
          const base = {
            shopId,
            code: voucherCode,
            benefit: voucherBenefit(target),
            url: `${BASE_URL}/shop/${shopId}`,
          };
          if (target.is_claimed_before) {
            return {
              text: `ℹ️ You already claimed \`${voucherCode}\`. Nothing was changed.`,
              data: { ...base, status: 'already_claimed' as const, savedCode: null },
            };
          }
          // The buttons render before React attaches their handlers; let it settle.
          await page.waitForTimeout(1500);
          // The strip renders one button per voucher, in payload order. Only click
          // when the counts line up, so a layout change can't claim the wrong one.
          const clicked = await page.evaluate(
            ({ all, claim, index, total }) => {
              const btns = Array.from(document.querySelectorAll('button')).filter((b) =>
                new RegExp(all, 'i').test((b.textContent || '').trim()),
              );
              if (btns.length !== total) return `mismatch:${btns.length}`;
              const b = btns[index];
              if (!new RegExp(claim, 'i').test((b.textContent || '').trim()))
                return 'not-claimable';
              b.click();
              return 'ok';
            },
            { all: VOUCHER_BUTTON, claim: VOUCHER_CLAIM, index, total: vouchers.length },
          );
          if (clicked === 'not-claimable') {
            return {
              text: `ℹ️ \`${voucherCode}\` is not claimable (already claimed or fully used). Nothing was changed.`,
              data: { ...base, status: 'not_claimable' as const, savedCode: null },
            };
          }
          if (clicked !== 'ok') {
            throw new ToolError(
              `The page's voucher buttons didn't line up with the shop's voucher list (${clicked}), so nothing was clicked.`,
            );
          }
          await waitForCollected(c, (x) => !!find(x, 'save_voucher'), 12000);
          const saved = find(c, 'save_voucher');
          if (!succeeded(saved)) {
            throw new ToolError(`Shopee did not confirm claiming \`${voucherCode}\`.`);
          }
          const code = (saved?.json as { data?: { voucher?: { voucher_code?: string } } })?.data
            ?.voucher?.voucher_code;
          if (code && code !== voucherCode) {
            return {
              text: `⚠️ Shopee saved \`${code}\`, not \`${voucherCode}\`. Check your voucher wallet.`,
              data: { ...base, status: 'saved_wrong_code' as const, savedCode: code },
            };
          }
          return {
            text: `🎟 Claimed \`${voucherCode}\` (${voucherBenefit(target)}) into your voucher wallet.\n🔗 ${BASE_URL}/shop/${shopId}`,
            data: { ...base, status: 'claimed' as const, savedCode: code ?? null },
          };
        },
      }),
  );
}
