/**
 * Checkout preview: what chosen cart lines would cost, as Shopee's own
 * checkout page computes it, without ordering anything.
 *
 * The rules that keep it from buying or leaking, enforced here:
 *  - Nothing on /checkout is ever clicked (Place Order sits there). The page is
 *    left as soon as its checkout/get response is read.
 *  - Lines are ticked with the cart page's own checkboxes, and the cart's ticks
 *    are put back as they were afterwards.
 *  - Only the fields of CheckoutPreview leave this module. The response also
 *    holds the buyer's address, phone, name and payment method; none of it is read.
 */
import type { Page } from 'playwright-core';
import { z } from 'zod';
import { collectedJson, oranzeCaptureAll, oranzeUrl } from '../api/client.js';
import { clickButton } from '../browser/buttons.js';
import type { CollectedResponse } from '../browser/capture.js';
import { CURRENCY } from '../browser/config.js';
import { NotedError, ToolError } from '../utils/errors.js';
import { cartLines, rowOf, waitForRow } from './cart/rows.js';
import type { CartResponse } from './cart/types.js';
import { checkoutPreviewFrom, formatCheckoutPreview } from './checkout/preview.js';
import type { CheckoutGetResponse, CheckoutPreview } from './checkout/preview.js';
import {
  assertOffCheckout,
  CHECKOUT_BUTTON,
  isPath,
  lineKey,
  linesToPreviewPartial,
  restoreSelection,
  toggleLine,
  togglesFor,
} from './checkout/ticks.js';
import type { CheckoutSelection } from './checkout/ticks.js';
import { defineTool, numericId } from './shared.js';

/** Tick the chosen lines, read Shopee's checkout figures, then put the ticks back. */
export async function priceSelectedLines(
  page: Page,
  got: CollectedResponse[],
  selection: CheckoutSelection,
  note: { text: string; extra?: string },
): Promise<CheckoutPreview> {
  const cart = await collectedJson<CartResponse>(got, isPath('/cart/get'), {
    timeoutMs: 30000,
    orThrow: new ToolError('The cart did not load. Nothing was changed.'),
  });
  const lines = cartLines(cart);
  const wasTicked = new Set(lines.filter((l) => l.checkout).map(lineKey));
  const { matched: wanted, skipped } = linesToPreviewPartial(lines, selection);
  if (!wanted.length) {
    note.extra =
      selection === 'selected'
        ? `ℹ️ No cart lines are ticked, so nothing was priced. Tick lines in the cart or pass explicit items. Cart lines: ${lines.map((l) => `${l.shopid}/${l.itemid}${l.modelid ? ` (model_id ${l.modelid})` : ''} "${l.name}"${l.checkout ? ' (ticked)' : ''}`).join('; ') || 'cart is empty'}.`
        : `ℹ️ None of the requested lines are in the cart. Skipped: ${skipped.map((s) => `${s.ref} — ${s.reason}`).join('; ')}`;
    return {
      shops: [],
      breakdown: [],
      protection: null,
      coinsUsed: 0,
      voucher: null,
      totalPayable: 0,
      canCheckout: false,
    };
  }
  if (skipped.length) {
    note.extra = `ℹ️ Skipped lines not in the cart: ${skipped.map((s) => `${s.ref} — ${s.reason}`).join('; ')}`;
  }
  const want = new Set(wanted.map(lineKey));
  // The Checkout button is only good once the page has painted the cart.
  await waitForRow(page, rowOf(wanted[0], lines));

  try {
    const toggles = togglesFor(lines, want);
    for (const line of toggles) {
      if (!(await toggleLine(page, got, line, lines))) {
        throw new ToolError(`Could not tick "${line.name}" in the cart. Nothing was ordered.`);
      }
    }
    // Shopee has accepted the ticks; let the page apply them to its total.
    if (toggles.length) await page.waitForTimeout(1000);
    assertOffCheckout(page);
    if (!(await clickButton(page, CHECKOUT_BUTTON))) {
      throw new ToolError(
        'Could not find an enabled Checkout button in the cart. Nothing was ordered.',
      );
    }
    return checkoutPreviewFrom(
      await collectedJson<CheckoutGetResponse>(got, isPath('/checkout/get'), {
        timeoutMs: 30000,
        orThrow: new ToolError('Shopee did not open its checkout page. Nothing was ordered.'),
      }),
    );
  } finally {
    note.text = await restoreSelection(page, got, wasTicked);
  }
}

async function previewCheckout(selection: CheckoutSelection) {
  const note: { text: string; extra?: string } = { text: '' };
  try {
    const preview = await oranzeCaptureAll(oranzeUrl('/cart'), {
      apiMatches: ['cart/get', 'cart/update', 'checkout/get'],
      interact: (page, got) => priceSelectedLines(page, got, selection, note),
    });
    return {
      text:
        formatCheckoutPreview(preview, CURRENCY) +
        (note.extra ? `\n${note.extra}` : '') +
        (note.text ? `\n${note.text}` : ''),
      data: {
        ...preview,
        currency: CURRENCY,
        restored: note.text === '',
        restoreNote: note.text || null,
      },
    };
  } catch (e) {
    // Whatever went wrong, a cart left with different ticks has to be said.
    throw note.text ? new NotedError(e, note.text) : e;
  }
}

export function registerCheckoutTools(): void {
  defineTool(
    'preview_checkout',
    {
      description:
        "Price cart lines the way Shopee's checkout page does, without placing an order: " +
        'merchandise subtotal, shipping per shop (courier and delivery days), service fee, damage protection, ' +
        'vouchers and coins applied, and the total payable. It ticks the chosen lines in the cart, opens the ' +
        'checkout page, reads the figures, leaves without clicking anything there, and puts the cart ticks back ' +
        'as they were. Shipping is priced to the saved default address. The items must already be in the cart ' +
        '(see get_cart).',
      inputSchema: {
        items: z
          .union([
            z.literal('selected'),
            z
              .array(
                z.object({
                  shopId: numericId('Shop ID of the cart line (from get_cart)'),
                  itemId: numericId('Item ID of the cart line (from get_cart)'),
                  modelId: numericId(
                    'model_id of the cart line. Required when the item is in the cart in several variants.',
                  ).optional(),
                }),
              )
              .min(1)
              .max(20),
          ])
          .describe(
            'The cart lines to price, or "selected" for the lines already ticked in the cart',
          ),
      },
      outputSchema: {
        currency: z.string(),
        shops: z.array(
          z.object({
            name: z.string(),
            items: z.array(
              z.object({
                name: z.string(),
                variant: z.string().nullable(),
                quantity: z.number(),
                price: z.number(),
              }),
            ),
            shippingFee: z.number(),
            courier: z.string().nullable(),
            deliveryDays: z.string().nullable(),
          }),
        ),
        breakdown: z.array(z.object({ label: z.string(), amount: z.number() })),
        protection: z.object({ name: z.string(), amount: z.number() }).nullable(),
        coinsUsed: z.number(),
        voucher: z.object({ code: z.string().nullable(), discount: z.number() }).nullable(),
        totalPayable: z.number(),
        canCheckout: z.boolean(),
        restored: z.boolean(),
        restoreNote: z.string().nullable(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    ({ items }) => previewCheckout(items),
  );
}
