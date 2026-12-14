import type {
  ShapeOutput,
  ZodRawShapeCompat,
} from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { BASE_URL } from '../browser/config.js';
import { ToolError } from '../utils/errors.js';
import type { ToolOutput } from '../utils/errors.js';

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: ZodRawShapeCompat;
  outputSchema?: ZodRawShapeCompat;
  annotations: ToolAnnotations;
  handler: (args: Record<string, unknown>) => Promise<string | ToolOutput>;
}

/**
 * Every tool, populated by the register* functions (see tools/register.ts).
 * The daemon runs these handlers; thin MCP clients only forward calls to it.
 * A handler returns the text to show, or `{ text, data }` when the tool
 * declares an outputSchema, with `data` matching it. Throw a ToolError (or
 * let any error escape) to report a failure; see withErrorHandling.
 */
export const TOOLS: ToolDef[] = [];

export function defineTool<S extends ZodRawShapeCompat>(
  name: string,
  config: {
    description: string;
    inputSchema: S;
    outputSchema?: ZodRawShapeCompat;
    annotations: ToolAnnotations;
  },
  handler: (args: ShapeOutput<S>) => Promise<string | ToolOutput>,
): void {
  TOOLS.push({
    name,
    description: config.description,
    inputSchema: config.inputSchema,
    outputSchema: config.outputSchema,
    annotations: config.annotations,
    handler: handler as ToolDef['handler'],
  });
}

export const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: true } as const;

/** Read-only tools over the user's own account data (closed world). */
export const ACCOUNT_READ = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** An ID that is interpolated into a Shopee URL, so digits only. */
export function normText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[a.length][b.length];
}

/**
 * The candidate closest to `want`: exact normalised match first, then
 * token containment either way, then small edit distance.
 */
export function fuzzyMatch(want: string, candidates: string[]): string | null {
  const w = normText(want);
  if (!w || !candidates.length) return null;
  const normed = candidates.map((c) => ({ c, n: normText(c) }));
  const exact = normed.find((x) => x.n === w);
  if (exact) return exact.c;
  const wTokens = w.split(' ');
  const contained = normed.find((x) => {
    const ct = x.n.split(' ');
    return wTokens.every((t) => ct.includes(t)) || ct.every((t) => wTokens.includes(t));
  });
  if (contained) return contained.c;
  let best: string | null = null;
  let bestD = Infinity;
  for (const { c, n } of normed) {
    const d = editDistance(w, n);
    if (d < bestD) { bestD = d; best = c; }
  }
  return bestD <= Math.max(1, Math.floor(w.length / 5)) ? best : null;
}

export const numericId = (description: string) =>
  z.string().regex(/^\d+$/, 'must be a numeric ID').describe(description);

export const limitArg = (fallback: number, noun: string) =>
  z
    .number()
    .int()
    .min(1)
    .default(fallback)
    .describe(`${noun} to show (default: ${fallback})`);

export const productArgs = {
  shopId: numericId('Numeric shop ID (from search_products)').optional(),
  itemId: numericId('Numeric item ID (the 🆔 in search_products)').optional(),
  url: z
    .string()
    .url()
    .optional()
    .describe(
      `Full product URL, e.g. ${BASE_URL}/product/78730497/47060432055, instead of the IDs`,
    ),
};

export interface ProductIds {
  shopId: string;
  itemId: string;
}

export function parseProductUrl(url: string): ProductIds | null {
  const m = url.match(/\/product\/(\d+)\/(\d+)/) ?? url.match(/-i\.(\d+)\.(\d+)/);
  return m ? { shopId: m[1], itemId: m[2] } : null;
}

export function parseProductRef(ref: string): ProductIds | null {
  const ids = /^\s*(\d+)\s*[/.,:\s]\s*(\d+)\s*$/.exec(ref);
  return ids ? { shopId: ids[1], itemId: ids[2] } : parseProductUrl(ref);
}

export function requireProductIds(args: {
  shopId?: string;
  itemId?: string;
  url?: string;
}): ProductIds {
  // Exactly one ID is never enough, and is never quietly overridden by a URL.
  if (Boolean(args.shopId) !== Boolean(args.itemId)) {
    throw new ToolError('Please provide both `shopId` and `itemId`, or a full product `url`.');
  }
  const ids =
    args.shopId && args.itemId
      ? { shopId: args.shopId, itemId: args.itemId }
      : args.url
        ? parseProductUrl(args.url)
        : null;
  if (!ids)
    throw new ToolError('Please provide both `shopId` and `itemId`, or a full product `url`.');
  return ids;
}
