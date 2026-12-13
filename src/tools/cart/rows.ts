import type { Page } from 'playwright-core';
import { pollUntil } from '../../browser/capture.js';
import type { CollectedResponse } from '../../browser/capture.js';
import { ToolError } from '../../utils/errors.js';
import type { CartItem, CartResponse } from './types.js';

export const cartLines = (cart: CartResponse): CartItem[] =>
  (cart.data?.cart_blocks ?? []).flatMap((b) => b.items ?? []);

/** The one cart line a call points at. Throws unless exactly one line matches. */
export function matchCartLine(
  lines: CartItem[],
  { shopId, itemId, modelId }: { shopId?: string; itemId: string; modelId?: string },
): CartItem {
  const matches = lines.filter(
    (l) =>
      (shopId === undefined || String(l.shopid) === shopId) &&
      String(l.itemid) === itemId &&
      (modelId === undefined || String(l.modelid) === modelId),
  );
  if (matches.length === 0) {
    throw new ToolError(
      `Item ${shopId ? `${shopId}/` : ''}${itemId}${modelId ? ` (model_id ${modelId})` : ''} is not in your cart (see get_cart). Nothing was changed.`,
    );
  }
  if (matches.length > 1) {
    throw new ToolError(
      `Item ${itemId} is in your cart in ${matches.length} variants. Pass the exact \`modelId\` from get_cart. Nothing was changed.`,
    );
  }
  return matches[0];
}

export interface ControlQuery {
  /**
   * The cart line whose row holds the control. Without one the whole page is
   * searched, which is how the product page's buy box is read.
   */
  line?: { shopid: number; itemid: number; variant: string };
  /** Label pattern of the button. Without one, the row's own checkbox. */
  control?: string;
  /** 'find' only counts the matching rows. */
  act: 'click' | 'read' | 'find';
}

interface ControlResult {
  /** Rows that matched `line`. Anything but 1 means nothing was touched. */
  rows: number;
  clicked: boolean;
  /** For 'read': what the quantity box beside the button shows. */
  value: string | null;
}

/**
 * Runs in the page. Finds one cart row from its product link
 * (…-i.<shopid>.<itemid>) and, when `variant` is given, its variation label,
 * then clicks or reads a control inside it. It acts only when exactly one row
 * matches, so a lookalike row is refused, never guessed at.
 *
 * Top-level, and free of named inner functions, on purpose: tsx wraps those in
 * a `__name` helper the page doesn't have.
 */
export function findControl({ line, control, act }: ControlQuery): ControlResult {
  let roots: Element[] = [document.body];
  if (line) {
    const href = new RegExp(`i\\.${line.shopid}\\.${line.itemid}(?!\\d)`);
    const rows = new Set<Element>();
    for (const a of Array.from(document.querySelectorAll('a'))) {
      if (!href.test(a.getAttribute('href') ?? '')) continue;
      // The row is the nearest ancestor holding a checkbox. One that holds
      // several is a whole shop's block, not a row.
      let row = a.parentElement;
      while (row && !row.querySelector('input[type="checkbox"]')) row = row.parentElement;
      if (row && row.querySelectorAll('input[type="checkbox"]').length === 1) rows.add(row);
    }
    // The label reads "Variations:<name>": the whole name, not a part of it,
    // so "L" never matches the "XL" row or a title that contains an L.
    const variant = line.variant.trim();
    roots = Array.from(rows).filter(
      (row) =>
        !variant ||
        Array.from(row.querySelectorAll('*')).some((el) => {
          const text = (el.textContent ?? '').trim();
          return (
            text === variant ||
            (text.endsWith(variant) && /[:：]\s*$/.test(text.slice(0, -variant.length)))
          );
        }),
    );
  }
  const none = { rows: roots.length, clicked: false, value: null };
  if (roots.length !== 1 || act === 'find') return none;

  if (!control) {
    const box = roots[0].querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (!box || box.disabled) return none;
    box.click();
    return { ...none, clicked: true };
  }
  const re = new RegExp(control, 'i');
  const button = Array.from(roots[0].querySelectorAll('button')).find(
    (b) =>
      re.test((b.getAttribute('aria-label') ?? '').trim()) || re.test((b.textContent ?? '').trim()),
  );
  if (!button) return none;
  if (act === 'read') {
    return { ...none, value: button.parentElement?.querySelector('input')?.value ?? null };
  }
  if (button.disabled) return none;
  button.click();
  return { ...none, clicked: true };
}

export const useControl = (page: Page, query: ControlQuery): Promise<ControlResult> =>
  page.evaluate(findControl, query);

/**
 * Wait for the cart page to paint this line's row. The payload that describes
 * it lands first, and the row gets its handlers as it is painted.
 */
export const waitForRow = (page: Page, line: ControlQuery['line']): Promise<boolean> =>
  pollUntil(async () => (await useControl(page, { line, act: 'find' })).rows > 0, {
    timeoutMs: 5000,
    intervalMs: 100,
  });

/**
 * How to find a line's row on the cart page. The variation label is checked
 * only when the item is in the cart more than once; otherwise the product link
 * already identifies the row.
 */
export const rowOf = (line: CartItem, lines: CartItem[]): NonNullable<ControlQuery['line']> => ({
  shopid: line.shopid,
  itemid: line.itemid,
  variant:
    lines.filter((l) => l.shopid === line.shopid && l.itemid === line.itemid).length > 1
      ? (line.model_name ?? '')
      : '',
});

type LineRef = Pick<CartItem, 'itemid' | 'modelid'>;

function findEntry(value: unknown, line: LineRef): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const entry = value as Record<string, unknown>;
  if (
    String(entry.itemid) === String(line.itemid) &&
    (line.modelid === undefined || String(entry.modelid) === String(line.modelid))
  ) {
    return entry;
  }
  for (const child of Object.values(entry)) {
    const hit = findEntry(child, line);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * This line's entry in each cart/update request that Shopee accepted. The entry
 * has to name both the item and the variant, so a click that landed on another
 * line is never counted. `actionTypes` are digits: 1 quantity, 2 delete, 4 tick.
 */
export function lineUpdates(
  got: CollectedResponse[],
  line: LineRef,
  actionTypes: string,
): Array<Record<string, unknown>> {
  const action = new RegExp(`"action_type":[${actionTypes}]\\b`);
  return got.flatMap((c) => {
    if (!c.url.includes('cart/update') || !action.test(c.postData)) return [];
    if ((c.json as { error?: unknown } | null)?.error) return [];
    try {
      const entry = findEntry(JSON.parse(c.postData), line);
      return entry ? [entry] : [];
    } catch {
      return [];
    }
  });
}

export const cartEdits = (got: CollectedResponse[], line: LineRef): number =>
  lineUpdates(got, line, '12').length;

/** The largest quantity change applied in one call, one click at a time. */
export const MAX_QUANTITY_STEP = 20;
