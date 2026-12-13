import { collectedJson, oranzeCaptureAll } from '../../api/client.js';
import type {
  PdpItem,
  PdpModel,
  PdpResponse,
  SelectVariationResponse,
} from '../../api/types/product.js';
import { clickForResponse, exactly, waitForButton } from '../../browser/buttons.js';
import { debug } from '../../browser/config.js';
import { envMs } from '../../utils/env.js';
import { formatCount } from '../../utils/format.js';
import { modelOptionLabels } from '../cart/buy-box.js';
import type { OptionLabel } from '../cart/buy-box.js';

const SELECT_API = 'cart_panel/select_variation_pc';

/** A ceiling for pathological listings; the time budget normally stops the loop first. */
const MAX_STOCK_LOOKUPS = 30;

/**
 * Wall-clock budget for a stock lookup, page load included. Lookups stop once
 * it's spent, so a long option list can't push the tool past the ~60s request
 * timeout most MCP clients default to. Partial results beat a dead request.
 */
// A budget under ~10s can't finish the page load, so it is ignored, not half-applied.
export const STOCK_BUDGET_MS = envMs(process.env.ORANZE_VARIANT_BUDGET_MS, 50000, 10000);

export interface VariantRow {
  modelId: number;
  name: string;
  /** Real amount × 100000. */
  price: number;
  priceBeforeDiscount?: number;
  /** Exact count, only present when the opt-in stock lookup ran. */
  stock?: number;
  /** Availability from get_pc; the fallback when exact counts weren't fetched. */
  inStock?: boolean;
  isPreOrder?: boolean;
}

/**
 * Normalise a listing's models into display rows, folding in exact stock counts
 * when the caller gathered them (keyed by variant name, which matches the tier
 * option label that was clicked).
 */
export function buildVariantRows(
  models: PdpModel[] | null | undefined,
  stockByName?: Map<string, number>,
): VariantRow[] {
  return (models ?? []).map((m) => {
    // `?? undefined` rather than `||`: a genuine 0 is a sold-out count, not a miss.
    const exact = stockByName?.get(m.name);
    return {
      modelId: m.model_id,
      name: m.name,
      price: m.price,
      priceBeforeDiscount: m.price_before_discount ?? undefined,
      stock: exact,
      inStock: m.has_stock ?? undefined,
      isPreOrder: m.extinfo?.is_pre_order,
    };
  });
}

export interface StockTarget {
  name: string;
  /** Option labels to click, one per real tier, that select this model. */
  labels: OptionLabel[];
}

/**
 * Models worth clicking for an exact stock count, on any number of axes:
 * each model with the option labels that select it (via modelOptionLabels).
 * `match` keeps models whose name or any of its labels contains it.
 */
export function stockTargets(item: PdpItem | undefined, match?: string): StockTarget[] {
  if (!item) return [];
  const needle = match?.trim().toLowerCase() ?? '';
  return (item.models ?? [])
    .flatMap((m) => {
      const labels = modelOptionLabels(item, m);
      if (labels === null) return [];
      if (
        needle &&
        !m.name.toLowerCase().includes(needle) &&
        !labels.some((l) => l.label.toLowerCase().includes(needle))
      ) {
        return [];
      }
      return [{ name: m.name, labels }];
    })
    .filter((t) => t.labels.length > 0)
    .slice(0, MAX_STOCK_LOOKUPS);
}

/**
 * Load the product page and click each variant's options for its exact stock
 * count, which Shopee reveals only in the response to selecting a variant.
 * Works on any number of axes: a model's labels come from modelOptionLabels,
 * and the last click's response holds that combination's count.
 */
export function lookUpStock(
  pageUrl: string,
  match?: string,
): Promise<{ data?: PdpResponse; stockByName: Map<string, number>; wanted: number }> {
  const deadline = Date.now() + STOCK_BUDGET_MS;
  return oranzeCaptureAll(pageUrl, {
    apiMatches: ['pdp/get_pc'],
    interact: async (page, got) => {
      const stockByName = new Map<string, number>();
      const data = await collectedJson<PdpResponse>(got, 'pdp/get_pc', { timeoutMs: 30000 });
      const targets = stockTargets(data?.data?.item, match);
      if (!targets.length) return { data, stockByName, wanted: 0 };
      if (!(await waitForButton(page, exactly(...targets[0].labels.map((l) => l.label))))) {
        debug('Variant options never rendered; skipping stock lookups');
        return { data, stockByName, wanted: targets.length };
      }
      // The buttons render before React attaches their handlers; let it settle.
      await page.waitForTimeout(3000);

      let spent = false;
      for (const target of targets) {
        if (spent) break;
        let selected: Awaited<ReturnType<typeof clickForResponse>>;
        for (const { label, optional } of target.labels) {
          // Each lookup is a full round trip, so check the budget before starting
          // another rather than discovering mid-flight that we've overrun.
          const remaining = deadline - Date.now();
          if (remaining < 3000) {
            debug(`Stock budget spent; ${stockByName.size}/${targets.length} gathered`);
            spent = true;
            break;
          }
          const timeoutMs = Math.min(8000, remaining);
          selected = await clickForResponse(
            page,
            exactly(label),
            SELECT_API,
            timeoutMs,
            remaining >= 2 * timeoutMs ? 2 : 1,
          );
          // No rendered button for a single-option tier: nothing to click.
          if (selected === undefined && optional) continue;
          if (!selected) break;
        }
        const json = (await selected?.json().catch(() => null)) as
          | SelectVariationResponse
          | null
          | undefined;
        if (typeof json?.data?.stock === 'number') stockByName.set(target.name, json.data.stock);
      }
      return { data, stockByName, wanted: targets.length };
    },
  });
}

export function stockLabel(r: VariantRow): string {
  if (r.stock !== undefined)
    return r.stock === 0 ? '❌ Out of stock' : `📦 ${formatCount(r.stock)} in stock`;
  if (r.inStock === true) return '✅ In stock';
  if (r.inStock === false) return '❌ Out of stock';
  return '📦 Stock unknown';
}
