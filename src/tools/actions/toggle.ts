import { collectedJson, oranzeCaptureAll } from '../../api/client.js';
import { clickButton } from '../../browser/buttons.js';
import { waitForCollected } from '../../browser/capture.js';
import type { CollectedResponse } from '../../browser/capture.js';
import { ToolError } from '../../utils/errors.js';

export const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export const find = (got: CollectedResponse[], match: string): CollectedResponse | undefined =>
  got.find((c) => c.url.includes(match));

/** Shopee's `{error: 0}` is success; anything else (or no response) is not. */
export const succeeded = (c: CollectedResponse | undefined): boolean =>
  !!c && !((c.json as { error?: number | null }).error ?? 0);

/** Runs in the page. Clicks the first button/link whose label contains `pattern`. */
function clickButtonContaining(pattern: string): boolean {
  const re = new RegExp(pattern, 'i');
  const el = Array.from(document.querySelectorAll('button, [role="button"], a')).find(
    (b) =>
      re.test(b.getAttribute('aria-label') ?? '') || re.test((b.textContent ?? '').trim()),
  ) as HTMLElement | undefined;
  if (!el || (el as HTMLButtonElement).disabled) return false;
  el.click();
  return true;
}

/**
 * Put a two-state button in the wanted state: read the current state from the
 * page's own payload, click only when it differs, and wait for Shopee to
 * confirm. Resolves to whether anything changed, with the payload.
 */
export function toggleViaButton<P>(
  pageUrl: string,
  t: {
    /** The response that holds the current state. */
    stateApi: string;
    /** The call the click fires. */
    actionApi: string;
    button: string;
    isOn: (payload: P) => boolean | undefined;
    want: boolean;
    /** For error messages: "product", "like", "unlike". */
    words: { page: string; button: string; action: string };
  },
): Promise<{ changed: boolean; payload: P }> {
  return oranzeCaptureAll(pageUrl, {
    apiMatches: [t.stateApi, t.actionApi],
    interact: async (page, got) => {
      const payload = await collectedJson<P>(got, t.stateApi, { timeoutMs: 30000 });
      const on = payload && t.isOn(payload);
      if (!payload || on === undefined) {
        throw new ToolError(`Could not read the ${t.words.page} page. Nothing was changed.`);
      }
      if (on === t.want) return { changed: false, payload };
      // The button renders before React attaches its handler; let it settle.
      await page.waitForTimeout(1500);
      const clicked =
        (await clickButton(page, t.button)) ||
        (await page.evaluate(clickButtonContaining, t.button).catch(() => false));
      if (!clicked) {
        throw new ToolError(`Could not find the ${t.words.button} button. Nothing was changed.`);
      }
      await waitForCollected(got, (c) => !!find(c, t.actionApi), 12000);
      if (!succeeded(find(got, t.actionApi))) {
        throw new ToolError(`Shopee did not confirm the ${t.words.action}.`);
      }
      return { changed: true, payload };
    },
  });
}
