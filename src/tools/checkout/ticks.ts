import type { Page } from 'playwright-core';
import { oranzeUrl } from '../../api/client.js';
import { waitForCollected } from '../../browser/capture.js';
import type { CollectedResponse } from '../../browser/capture.js';
import { ToolError } from '../../utils/errors.js';
import {
  cartLines,
  lineUpdates,
  matchCartLine,
  rowOf,
  useControl,
  waitForRow,
} from '../cart/rows.js';
import type { CartItem, CartResponse } from '../cart/types.js';

export type CheckoutSelection =
  'selected' | Array<{ shopId: string; itemId: string; modelId?: string }>;

export const lineKey = (l: CartItem): string => `${l.shopid}/${l.itemid}/${l.modelid ?? 0}`;

/** The lines to preview. Refuses anything that is not exactly one cart line. */
export function linesToPreview(lines: CartItem[], selection: CheckoutSelection): CartItem[] {
  if (selection === 'selected') {
    const ticked = lines.filter((l) => l.checkout);
    if (!ticked.length) {
      throw new ToolError(
        'No cart lines are ticked. Pass `items` to choose which lines to preview. Nothing was changed.',
      );
    }
    return ticked;
  }
  return selection.map((ref) => matchCartLine(lines, ref));
}

/**
 * Like linesToPreview, but per-line failures are collected instead of
 * aborting: preview what matches and report the rest.
 */
export function linesToPreviewPartial(
  lines: CartItem[],
  selection: CheckoutSelection,
): { matched: CartItem[]; skipped: Array<{ ref: string; reason: string }> } {
  if (selection === 'selected') {
    return { matched: lines.filter((l) => l.checkout), skipped: [] };
  }
  const matched: CartItem[] = [];
  const skipped: Array<{ ref: string; reason: string }> = [];
  for (const ref of selection) {
    const label = `${ref.shopId}/${ref.itemId}${ref.modelId ? ` (model_id ${ref.modelId})` : ''}`;
    try {
      matched.push(matchCartLine(lines, ref));
    } catch (e) {
      skipped.push({ ref: label, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return { matched, skipped };
}

/** Lines whose checkbox must be clicked so that exactly `want` is ticked. */
export const togglesFor = (lines: CartItem[], want: Set<string>): CartItem[] =>
  lines.filter((l) => Boolean(l.checkout) !== want.has(lineKey(l)));

export const CHECKOUT_BUTTON =
  '^(check ?out|finalizar compra|thanh toán|ชำระเงิน|結帳|结账|去買單|去买单)( ?\\(\\d+\\))?$';

export const isPath =
  (path: string) =>
  (c: CollectedResponse): boolean =>
    new URL(c.url).pathname.endsWith(path);

const responsesTo = (got: CollectedResponse[], path: string): CollectedResponse[] =>
  got.filter(isPath(path));

/** Accepted cart/update calls that left this line's checkbox in the `ticked` state. */
export const selectionUpdates = (
  got: CollectedResponse[],
  line: CartItem,
  ticked: boolean,
): number =>
  lineUpdates(got, line, '4').filter((e) => e.checkout === undefined || e.checkout === ticked)
    .length;

/** Every click in this module goes through here, so none can land on the checkout page. */
export function assertOffCheckout(page: Page): void {
  if (new URL(page.url()).pathname.startsWith('/checkout')) {
    throw new Error('Refusing to click anything on the checkout page.');
  }
}

export async function toggleLine(
  page: Page,
  got: CollectedResponse[],
  line: CartItem,
  lines: CartItem[],
): Promise<boolean> {
  assertOffCheckout(page);
  const want = !line.checkout;
  const before = selectionUpdates(got, line, want);
  const row = rowOf(line, lines);
  await waitForRow(page, row);
  const { clicked } = await useControl(page, { line: row, act: 'click' });
  return (
    clicked && (await waitForCollected(got, (c) => selectionUpdates(c, line, want) > before, 12000))
  );
}

const RESTORE_FAILED =
  "⚠️ Could not confirm that your cart's ticked lines are back as they were. Check them in the cart.";

/**
 * Put the ticks back and confirm they held: read the cart, click the lines that
 * differ from `ticked`, and read it again. A click Shopee acknowledged is not
 * proof, so only a read that needs no clicks counts as restored.
 */
export async function restoreTicks(
  read: () => Promise<CartItem[] | undefined>,
  toggle: (line: CartItem, lines: CartItem[]) => Promise<boolean>,
  ticked: Set<string>,
): Promise<boolean> {
  for (let round = 0; ; round++) {
    const lines = await read();
    if (!lines) return false;
    const off = togglesFor(lines, ticked);
    if (!off.length) return true;
    if (round === 2) return false;
    for (const line of off) if (!(await toggle(line, lines))) break;
  }
}

export async function restoreSelection(
  page: Page,
  got: CollectedResponse[],
  ticked: Set<string>,
): Promise<string> {
  const read = async (): Promise<CartItem[] | undefined> => {
    const seen = responsesTo(got, '/cart/get').length;
    await page.goto(oranzeUrl('/cart'), { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForCollected(got, (c) => responsesTo(c, '/cart/get').length > seen, 30000);
    const fresh = responsesTo(got, '/cart/get')[seen];
    return fresh && cartLines(fresh.json as CartResponse);
  };
  try {
    const restored = await restoreTicks(
      read,
      (line, lines) => toggleLine(page, got, line, lines),
      ticked,
    );
    return restored ? '' : RESTORE_FAILED;
  } catch {
    return RESTORE_FAILED;
  }
}

