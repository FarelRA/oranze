import type { Page } from 'playwright-core';
import { collectedJson, oranzeCaptureAll, oranzeUrl } from '../../api/client.js';
import type { PdpItem, PdpModel, PdpResponse } from '../../api/types/product.js';
import { clickButton, clickForResponse, exactly, waitForButton } from '../../browser/buttons.js';
import { pollUntil } from '../../browser/capture.js';
import { CURRENCY } from '../../browser/config.js';
import { ToolError } from '../../utils/errors.js';
import { amount, formatPrice } from '../../utils/format.js';
import { optionTiers } from '../product/summary.js';
import type { ProductIds } from '../shared.js';
import { formatAdded } from './format.js';
import { useControl } from './rows.js';

/**
 * One option to click to select a model. `optional` marks a tier with a
 * single option: Shopee usually renders no selector for it, but gift/bonus
 * tiers do render one, and leaving it unclicked silently blocks Add to Cart
 * (the button stays enabled and does nothing). Optional clicks may be
 * skipped when no button is rendered; required ones must land.
 */
export interface OptionLabel {
  label: string;
  optional: boolean;
}

/** The option labels (one per real tier) that select `model` on the product page. */
export function modelOptionLabels(item: PdpItem, model: PdpModel): OptionLabel[] | null {
  const real = optionTiers(item);
  if (real.length === 0) return [];
  // tier_index is positional over every tier, placeholders included.
  const tiers = item.tier_variations ?? [];
  const indexes = model.extinfo?.tier_index ?? [];
  if (indexes.length !== tiers.length) return null;
  const picks = tiers.map((t, i) => (real.includes(t) ? t.options[indexes[i]] : ''));
  const valid = picks.every((l, i) => !real.includes(tiers[i]) || (l ?? '').trim() !== '');
  if (!valid) return null;
  return tiers.flatMap((t, i) =>
    real.includes(t) ? [{ label: picks[i], optional: t.options.length === 1 }] : [],
  );
}

const ADD_TO_CART =
  'add to cart|masukkan keranjang|tambah ke keranjang|adicionar ao carrinho|thêm vào giỏ hàng|เพิ่มลงรถเข็น|加入購物車|加入购物车';

const SELECT_API = 'cart_panel/select_variation_pc';

// Quantity steppers and the cart row's remove link, in the storefront languages
// the account tools support (English, Indonesian, Chinese).
export const INCREASE = '^(increase|tambah|aumentar|tăng|เพิ่ม|增加)$';

export const DECREASE = '^(decrease|kurangi|diminuir|giảm|ลด|減少|减少)$';

export const DELETE = '^(delete|hapus|excluir|remover|xóa|xoá|ลบ|刪除|删除)$';

/**
 * Set the buy box quantity by clicking its "+", since the box itself is a React-owned
 * text input that ignores programmatic fills. Picking a variant re-renders the
 * box and resets it to 1, so this re-reads after every click and keeps going
 * until it shows the target; it throws rather than add a different quantity.
 */
async function setQuantity(page: Page, quantity: number): Promise<number> {
  const read = async (): Promise<string | null> =>
    (await useControl(page, { control: INCREASE, act: 'read' })).value;
  let shown = await read();
  for (let attempt = 0; attempt < quantity + 5 && shown !== String(quantity); attempt++) {
    if (shown !== null && Number(shown) > quantity) break;
    const before = shown;
    if (!(await clickButton(page, INCREASE))) break;
    await pollUntil(async () => (shown = await read()) !== before, {
      timeoutMs: 350,
      intervalMs: 50,
    });
  }
  if (shown === null || Number(shown) < 1) {
    throw new ToolError(
      `Could not set the quantity to ${quantity} (the page shows ${shown ?? 'nothing'}). Nothing was added.`,
    );
  }
  // The buy box caps at stock/a purchase limit: whatever it settled on is
  // what gets added, and the caller reports that quantity honestly.
  return Number(shown);
}

/** The variant to add: the one asked for, or the only one a single-SKU listing has. */
export function pickModel(item: PdpItem, modelId?: string): PdpModel | undefined {
  const models = item.models ?? [];
  if (!modelId && models.length > 1) {
    throw new ToolError(
      `This listing has ${models.length} variants. Call get_product_variants and pass the exact \`modelId\`. Nothing was added.`,
    );
  }
  const model = modelId ? models.find((m) => String(m.model_id) === modelId) : models[0];
  if (modelId && !model) {
    throw new ToolError(
      `model_id ${modelId} is not a variant of this listing. Call get_product_variants for valid IDs. Nothing was added.`,
    );
  }
  if (model?.has_stock === false) {
    throw new ToolError(`"${model.name}" is out of stock. Nothing was added.`);
  }
  return model;
}

/** Click each option label that selects the model, waiting for Shopee to register each one. */
async function selectVariantOptions(page: Page, labels: OptionLabel[]): Promise<void> {
  await waitForButton(page, ADD_TO_CART);
  // The buy box renders before React attaches its handlers; let it settle.
  await page.waitForTimeout(1500);
  for (const { label, optional } of labels) {
    const selected = await clickForResponse(page, exactly(label), SELECT_API, 6000);
    if (selected === undefined) {
      // No rendered button: fine for a single-option tier, fatal otherwise.
      if (optional) continue;
      throw new ToolError(`Could not select the "${label}" option on the page. Nothing was added.`);
    }
    if (!selected) {
      throw new ToolError(`Shopee did not register the "${label}" option. Nothing was added.`);
    }
  }
  // Picking a variant re-renders the buy box; let that finish first.
  if (labels.length) await page.waitForTimeout(1200);
}

/**
 * Add one product to the cart through the product page's own buy box: one page
 * load, then select the variant, set the quantity and click "Add to Cart", and
 * only that; the solid "Buy Now" button, which heads into checkout, is never a
 * fallback.
 */
export async function addToCart(ids: ProductIds, modelId: string | undefined, quantity: number) {
  const productUrl = oranzeUrl(`/product/${ids.shopId}/${ids.itemId}`);

  return oranzeCaptureAll(productUrl, {
    apiMatches: ['pdp/get_pc'],
    interact: async (page, got) => {
      const data = await collectedJson<PdpResponse>(got, 'pdp/get_pc', { timeoutMs: 30000 });
      const item = data?.data?.item;
      if (!item) throw new ToolError('Could not read product data. Nothing was added.');

      let model: PdpModel | undefined;
      try {
        model = pickModel(item, modelId);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!/has \d+ variants|is not a variant|out of stock/.test(msg)) throw e;
        const variantsText = (item.models ?? [])
          .map(
            (m) =>
              `- ${m.name} (model_id ${m.model_id}) ${formatPrice(m.price, item.currency || CURRENCY)} ${m.has_stock === false ? '— out of stock' : '— in stock'}`,
          )
          .join('\n');
        return {
          text:
            `ℹ️ Nothing was added: ${msg}\n` +
            `📦 ${item.title ?? 'Item'}\n` +
            (variantsText ? `Variants:\n${variantsText}\n` : '') +
            `Call add_to_cart again with the exact modelId.\n🔗 ${productUrl}`,
          data: {
            shopId: ids.shopId,
            itemId: ids.itemId,
            url: productUrl,
            title: item.title ?? '',
            variant: null,
            quantity: 0,
            unitPrice: null,
            lineTotal: null,
            currency: item.currency || CURRENCY,
            modelId: modelId ?? null,
            recordedModelId: null,
          },
        };
      }
      const labels = model ? modelOptionLabels(item, model) : [];
      if (labels === null) {
        throw new ToolError("Could not map this variant to the page's options. Nothing was added.");
      }

      await selectVariantOptions(page, labels);
      const achieved = await setQuantity(page, quantity);

      // One attempt only: a second click could add the item twice.
      const added = await clickForResponse(page, ADD_TO_CART, '/api/v4/cart/add_to_cart', 15000, 1);
      if (added === undefined) {
        throw new ToolError('Could not find an enabled "Add to Cart" button. Nothing was added.');
      }
      if (!added) throw new ToolError('Shopee did not confirm the cart update.');
      const result = (await added.json()) as { error?: number; error_msg?: string };
      if (result.error) {
        throw new ToolError(
          `Shopee rejected the cart update: ${result.error_msg || `error ${result.error}`}`,
        );
      }

      const sentBody = added.request().postData();
      const price = model?.price ?? data.data?.product_price?.price?.single_value;
      return {
        text: formatAdded(data.data, model, achieved, productUrl, sentBody),
        data: {
          shopId: ids.shopId,
          itemId: ids.itemId,
          url: productUrl,
          title: item.title ?? '',
          variant: model?.name ?? null,
          quantity: achieved,
          unitPrice: price !== undefined ? amount(price) : null,
          lineTotal: price !== undefined ? amount(price * achieved) : null,
          currency: item.currency || CURRENCY,
          modelId: model ? String(model.model_id) : null,
          recordedModelId: /"modelid":(\d+)/.exec(sentBody ?? '')?.[1] ?? null,
        },
      };
    },
  });
}

