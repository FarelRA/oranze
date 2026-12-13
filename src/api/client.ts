import { captureAll, captureJson, waitForCollected } from '../browser/capture.js';
import type { CaptureOptions, CollectedResponse, CollectOptions } from '../browser/capture.js';
import { BASE_URL } from '../browser/config.js';
import { isLoggedIn } from '../browser/context.js';

type CaptureFn = (pageUrl: string, opts: CaptureOptions) => Promise<unknown>;
type LoginCheckFn = () => Promise<boolean>;

/** Shopee's anti-bot/anti-fraud rejection. */
const ANTIBOT_ERROR = 90309999;

export class OranzeAPIError extends Error {
  override name = 'OranzeAPIError';
}

export class OranzeAuthRequiredError extends OranzeAPIError {
  override name = 'OranzeAuthRequiredError';
  constructor() {
    super(
      'Shopee needs a signed-in session. Quit the MCP client and run ' +
        '`npx -y @farelra/oranze login` in a terminal to sign in, then retry.',
    );
  }
}

// Addressed to the person, not the agent: only they can solve a captcha, and an
// agent told to "call login" does so at once without anything being solved.
const SOLVE_CAPTCHA_HINT =
  'Ask the user to run `npx -y @farelra/oranze login` in a terminal and solve it there. ' +
  'When they say it is done, retry the call.';

export async function checkOranzeJson(
  json: unknown,
  apiMatch: string,
  checkLogin: LoginCheckFn = isLoggedIn,
): Promise<void> {
  const { error, error_msg } = (json ?? {}) as { error?: number | null; error_msg?: string };
  if (!error) return;
  if (error === ANTIBOT_ERROR) {
    // Signed out, the gate wants a login. Signed in, it wants a captcha solved,
    // and telling that user to "log in" sends them in a circle.
    if (!(await checkLogin())) throw new OranzeAuthRequiredError();
    throw new OranzeAPIError(
      `Shopee's anti-bot check wants a captcha solved (error ${ANTIBOT_ERROR}, ${apiMatch}). ` +
        SOLVE_CAPTCHA_HINT,
    );
  }
  throw new OranzeAPIError(
    `Shopee API error ${error}${error_msg ? `: ${error_msg}` : ''} for ${apiMatch}`,
  );
}

interface OranzeCaptureOptions {
  timeoutMs?: number;
  capture?: CaptureFn;
  /** Injectable for tests, and for the reads Shopee serves anonymously. */
  checkLogin?: LoginCheckFn;
}

/**
 * Load a Shopee page and capture the JSON that its own app fetches from
 * `/api/v4/*`, the only way to obtain data past the per-request anti-fraud
 * signature (a hand-rolled fetch lacks the af-ac-enc-dat / x-sap-sec headers).
 * One attempt: the signed-out case fails fast on the cookie check, and a
 * capture that times out says so instead of guessing at a cause.
 *
 * @param pageUrl   the Shopee page to load (its app fires the API call)
 * @param apiMatch  substring identifying the target /api/v4 response
 */
export async function oranzeCapture<T>(
  pageUrl: string,
  apiMatch: string,
  { timeoutMs = 60000, capture = captureJson, checkLogin = isLoggedIn }: OranzeCaptureOptions = {},
): Promise<T> {
  await requireLogin(checkLogin);
  try {
    const json = (await capture(pageUrl, { apiMatch, timeoutMs })) as T;
    await checkOranzeJson(json, apiMatch, checkLogin);
    return json;
  } catch (e) {
    if (e instanceof OranzeAPIError) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    throw new OranzeAPIError(`Browser error loading ${apiMatch}: ${msg}`);
  }
}

/**
 * captureAll for tools that drive the page: fails fast when signed out, and
 * reports an anti-bot rejection in anything collected instead of letting the
 * caller mistake a blocked response for an empty one. Resolves to what
 * `interact` returned.
 */
export async function oranzeCaptureAll<T>(pageUrl: string, opts: CollectOptions<T>): Promise<T> {
  await requireLogin();
  const refuseBlocked = async (collected: CollectedResponse[]): Promise<void> => {
    for (const c of collected) {
      if ((c.json as { error?: unknown } | null)?.error === ANTIBOT_ERROR) {
        await checkOranzeJson(c.json, opts.apiMatches.find((m) => c.url.includes(m)) ?? c.url);
      }
    }
  };
  const { value, collected } = await captureAll(pageUrl, {
    ...opts,
    interact: async (page, got) => {
      try {
        return await opts.interact(page, got);
      } catch (e) {
        // A block explains the failure better than whatever it made go missing.
        await refuseBlocked(got);
        throw e;
      }
    },
  });
  await refuseBlocked(collected);
  return value;
}

/**
 * The first collected response that `match` picks (a URL substring, or a test),
 * error-checked like oranzeCapture's. Waits up to `timeoutMs` for it. If the
 * page never fired it, throws `orThrow` when given and resolves to undefined
 * otherwise.
 */
export async function collectedJson<T>(
  collected: CollectedResponse[],
  match: string | ((c: CollectedResponse) => boolean),
  opts: { timeoutMs?: number; orThrow: Error },
): Promise<T>;
export async function collectedJson<T>(
  collected: CollectedResponse[],
  match: string | ((c: CollectedResponse) => boolean),
  opts?: { timeoutMs?: number },
): Promise<T | undefined>;
export async function collectedJson<T>(
  collected: CollectedResponse[],
  match: string | ((c: CollectedResponse) => boolean),
  { timeoutMs = 0, orThrow }: { timeoutMs?: number; orThrow?: Error } = {},
): Promise<T | undefined> {
  const picks = typeof match === 'string' ? (c: CollectedResponse) => c.url.includes(match) : match;
  await waitForCollected(collected, (c) => c.some(picks), timeoutMs);
  const hit = collected.find(picks);
  if (!hit) {
    if (orThrow) throw orThrow;
    return undefined;
  }
  await checkOranzeJson(hit.json, typeof match === 'string' ? match : new URL(hit.url).pathname);
  return hit.json as T;
}

/** Build an absolute Shopee URL from a path. */
export function oranzeUrl(pathAndQuery: string): string {
  return `${BASE_URL}${pathAndQuery.startsWith('/') ? '' : '/'}${pathAndQuery}`;
}

export async function requireLogin(checkLogin: LoginCheckFn = isLoggedIn): Promise<void> {
  if (!(await checkLogin())) throw new OranzeAuthRequiredError();
}
