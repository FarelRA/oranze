/**
 * Cart tools.
 *
 * Every change goes through Shopee's own UI (the product page's Add to Cart,
 * the cart page's +/−/Delete), never a hand-crafted request, and nothing here
 * ever checks out or pays.
 */
import { z } from 'zod';
import { collectedJson, oranzeCapture, oranzeCaptureAll, oranzeUrl } from '../api/client.js';
import { waitForCollected } from '../browser/capture.js';
import { BASE_URL, CURRENCY } from '../browser/config.js';
import { ToolError } from '../utils/errors.js';
import { addToCart, DECREASE, DELETE, INCREASE } from './cart/buy-box.js';
import { formatCart, summarizeCart } from './cart/format.js';
import {
  cartEdits,
  cartLines,
  matchCartLine,
  rowOf,
  useControl,
  waitForRow,
} from './cart/rows.js';
import type { CartItem, CartResponse } from './cart/types.js';
import { defineTool, numericId, productArgs, requireProductIds } from './shared.js';

export function registerCartTools(): void {
  defineTool(
    'get_cart',
    {
      description:
        'Read your Shopee cart: items grouped by shop, with variant, quantity, unit and line prices, ' +
        'model IDs, and which lines are ticked for checkout. Changes nothing.',
      inputSchema: {},
      outputSchema: {
        currency: z.string(),
        itemCount: z.number(),
        subtotal: z.number(),
        shops: z.array(
          z.object({
            shopId: z.string().nullable(),
            name: z.string(),
            items: z.array(
              z.object({
                itemId: z.string(),
                modelId: z.string().nullable(),
                name: z.string(),
                variant: z.string().nullable(),
                quantity: z.number(),
                unitPrice: z.number(),
                lineTotal: z.number(),
                priceBeforeDiscount: z.number().nullable(),
                ticked: z.boolean(),
                url: z.string(),
              }),
            ),
          }),
        ),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const data = await oranzeCapture<CartResponse>(oranzeUrl('/cart'), 'cart/get');
      const blocks = data.data?.cart_blocks ?? [];
      return { text: formatCart(blocks, CURRENCY), data: summarizeCart(blocks, CURRENCY) };
    },
  );

  defineTool(
    'add_to_cart',
    {
      description:
        "Add a product to your Shopee cart by clicking Shopee's own " +
        '"Add to Cart" button. Never checks out or pays. For a listing with variants, call get_product_variants ' +
        'first and pass the exact modelId. Without it, nothing is added. Call this only when the user asks for it.',
      inputSchema: {
        ...productArgs,
        modelId: numericId(
          'Exact model_id from get_product_variants. Required when the listing has variants.',
        ).optional(),
        quantity: z
          .number()
          .int()
          .min(1)
          .max(20)
          .default(1)
          .describe('Quantity to add, 1-20 (default: 1)'),
      },
      outputSchema: {
        shopId: z.string(),
        itemId: z.string(),
        url: z.string(),
        title: z.string(),
        variant: z.string().nullable(),
        quantity: z.number(),
        unitPrice: z.number().nullable(),
        lineTotal: z.number().nullable(),
        currency: z.string(),
        modelId: z.string().nullable(),
        recordedModelId: z.string().nullable(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    ({ modelId, quantity, ...product }) =>
      addToCart(requireProductIds(product), modelId, quantity),
  );

  defineTool(
    'update_cart_item',
    {
      description:
        'Change the quantity of a line already in the cart, or remove it ' +
        "with quantity=0, by clicking the cart page's own plus, minus and Delete controls. Get itemId and modelId " +
        'from get_cart. Call this only when the user asks for it.',
      inputSchema: {
        itemId: numericId('Numeric item ID of the cart line (from get_cart)'),
        modelId: numericId(
          'model_id of the cart line (from get_cart). Required when the item is in the cart in several variants.',
        ).optional(),
        quantity: z
          .number()
          .int()
          .min(0)
          .max(999)
          .describe(
            'New quantity; 0 removes the line.',
          ),
      },
      outputSchema: {
        itemId: z.string(),
        modelId: z.string().nullable(),
        name: z.string(),
        quantity: z.number(),
        appliedQuantity: z.number(),
        changed: z.boolean(),
        removed: z.boolean(),
        url: z.string(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    ({ itemId, modelId, quantity }) =>
      oranzeCaptureAll(oranzeUrl('/cart'), {
        apiMatches: ['cart/get', 'cart/update'],
        interact: async (page, got) => {
          const cart = await collectedJson<CartResponse>(got, 'cart/get', {
            timeoutMs: 30000,
            orThrow: new ToolError('The cart did not load. Nothing was changed.'),
          });
          const lines = cartLines(cart);
          let item: CartItem;
          try {
            item = matchCartLine(lines, { itemId, modelId });
          } catch (e) {
            const candidates = lines
              .filter((l) => String(l.itemid) === itemId)
              .map((l) => `${l.shopid}/${l.itemid}${l.modelid ? ` (model_id ${l.modelid})` : ''} "${l.name}" ×${l.quantity}`)
              .join('; ');
            return {
              text:
                `ℹ️ ${e instanceof Error ? e.message : String(e)} Nothing was changed.` +
                (candidates ? ` Matching cart lines: ${candidates}.` : ` Cart lines: ${lines.map((l) => `${l.shopid}/${l.itemid}`).join(', ') || 'none'}.`),
              data: {
                itemId,
                modelId: modelId ?? null,
                name: '',
                quantity,
                appliedQuantity: 0,
                changed: false,
                removed: false,
                url: `${BASE_URL}/cart`,
              },
            };
          }
          const name = `${item.name}${item.model_name ? ` (${item.model_name})` : ''}`;
          const diff = quantity - item.quantity;
          if (quantity !== 0 && diff === 0) {
            return {
              text: `ℹ️ Quantity is already ${quantity}. Nothing was changed.`,
              data: {
                itemId,
                modelId: modelId ?? null,
                name,
                quantity,
                appliedQuantity: quantity,
                changed: false,
                removed: false,
                url: `${BASE_URL}/product/${item.shopid}/${item.itemid}`,
              },
            };
          }
          const row = rowOf(item, lines);
          await waitForRow(page, row);
          const click = async (control: string): Promise<boolean> => {
            const hit = await useControl(page, { line: row, control, act: 'click' });
            if (hit.rows !== 1 && !cartEdits(got, item)) {
              throw new ToolError(
                `Could not single out this line on the cart page (${hit.rows} rows match it). Nothing was changed.`,
              );
            }
            return hit.clicked;
          };

          if (quantity === 0) {
            if (!(await click(DELETE))) {
              throw new ToolError(
                "Could not find this line's Delete button. Nothing was changed.",
              );
            }
            if (!(await waitForCollected(got, (c) => cartEdits(c, item) > 0, 12000))) {
              throw new ToolError(`Shopee did not confirm removing ${name}.`);
            }
            return {
              text: `🗑 Removed from your cart: ${name}\n🔗 ${BASE_URL}/product/${item.shopid}/${item.itemid}`,
              data: {
                itemId,
                modelId: modelId ?? null,
                name,
                quantity: 0,
                appliedQuantity: 0,
                changed: true,
                removed: true,
                url: `${BASE_URL}/product/${item.shopid}/${item.itemid}`,
              },
            };
          }

          for (let n = 0; n < Math.abs(diff); n++) {
            const before = cartEdits(got, item);
            if (!(await click(diff > 0 ? INCREASE : DECREASE))) break;
            if (!(await waitForCollected(got, (c) => cartEdits(c, item) > before, 12000))) break;
          }
          const applied = cartEdits(got, item);
          return {
            text:
              applied === Math.abs(diff)
                ? `✅ ${name}: quantity ${item.quantity} → ${quantity}\n🔗 ${BASE_URL}/product/${item.shopid}/${item.itemid}`
                : `⚠️ ${name}: only reached quantity ${item.quantity + Math.sign(diff) * applied} of ${quantity} (stock or a purchase limit may cap it).\n🔗 ${BASE_URL}/product/${item.shopid}/${item.itemid}`,
            data: {
              itemId,
              modelId: modelId ?? null,
              name,
              quantity,
              appliedQuantity: item.quantity + Math.sign(diff) * applied,
              changed: applied > 0,
              removed: false,
              url: `${BASE_URL}/product/${item.shopid}/${item.itemid}`,
            },
          };
        },
      }),
  );
}
