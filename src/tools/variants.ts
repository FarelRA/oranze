import { z } from 'zod';
import { oranzeCapture, oranzeUrl } from '../api/client.js';
import type { PdpItem, PdpResponse } from '../api/types/product.js';
import { BASE_URL, CURRENCY } from '../browser/config.js';
import { cached } from '../utils/cache.js';
import { ToolError } from '../utils/errors.js';
import { amount, formatPrice } from '../utils/format.js';
import { optionTiers } from './product/summary.js';
import { defineTool, productArgs, READ_ONLY, requireProductIds } from './shared.js';
import { buildVariantRows, lookUpStock, STOCK_BUDGET_MS, stockLabel } from './variants/stock.js';
import type { VariantRow } from './variants/stock.js';


function variantReport(
  item: PdpItem,
  rows: VariantRow[],
  opts: { includeStock: boolean; wanted: number; match?: string },
) {
  const { includeStock, wanted, match } = opts;
  const tiers = optionTiers(item);
  const currency = item.currency || CURRENCY;
  const prices = rows.map((r) => r.price);
  const range =
    prices.length > 1 && Math.min(...prices) !== Math.max(...prices)
      ? ` | 💰 ${formatPrice(Math.min(...prices), currency)} to ${formatPrice(Math.max(...prices), currency)}`
      : '';
  const lines: string[] = [
    `🎚 **${item.title}**`,
    `${rows.length} variant${rows.length === 1 ? '' : 's'}${tiers.length ? ` | ${tiers.map((t) => t.name).join(' × ')}` : ''}${range}`,
    '',
  ];

  rows.forEach((r, i) => {
    const before =
      r.priceBeforeDiscount && r.priceBeforeDiscount > r.price
        ? ` ~~${formatPrice(r.priceBeforeDiscount, currency)}~~ (-${Math.round((1 - r.price / r.priceBeforeDiscount) * 100)}%)`
        : '';
    lines.push(`${i + 1}. **${r.name}**`);
    lines.push(`   💰 ${formatPrice(r.price, currency)}${before}`);
    lines.push(
      `   ${stockLabel(r)}${r.isPreOrder ? ' | ⏳ Pre-order' : ''} | 🆔 model_id: \`${r.modelId}\``,
    );
    if (i < rows.length - 1) lines.push('');
  });

  if (!includeStock) {
    lines.push('', '💡 Set `includeStock=true` for exact per-variant stock counts.');
  } else if (wanted === 0) {
    lines.push(
      '',
      match
        ? `⚠️ No variant name contains "${match}", so nothing was looked up. ` +
            'Check the names above and retry, or drop `match`.'
        : '⚠️ No variant options can be clicked for exact counts on this listing. Showing availability instead.',
    );
  } else {
    const got = rows.filter((r) => r.stock !== undefined).length;
    if (got < wanted) {
      // The lookup is capped by a time budget so the call stays inside the
      // ~60s most MCP clients allow; say so rather than look inconsistent.
      lines.push(
        '',
        `⚠️ Exact counts for ${got} of ${wanted} variants${match ? ` matching "${match}"` : ''}. The rest ` +
          `show availability only. Each count costs a round trip and the lookup stopped after ` +
          `${Math.round(STOCK_BUDGET_MS / 1000)}s. Narrow it with \`match\`, or raise ` +
          `\`ORANZE_VARIANT_BUDGET_MS\` together with your client's request timeout.`,
      );
    } else if (match) {
      lines.push(
        '',
        `ℹ️ Exact counts for the ${got} variant${got === 1 ? '' : 's'} matching "${match}"; ` +
          'the rest show availability only. Drop `match` to cover them all.',
      );
    }
  }

  lines.push('', `🔗 ${BASE_URL}/product/${item.shop_id}/${item.item_id}`);

  return {
    text: lines.join('\n'),
    data: {
      title: item.title,
      currency,
      tiers: tiers.map((t) => t.name),
      variants: rows.map((r) => ({
        modelId: String(r.modelId),
        name: r.name,
        price: amount(r.price) ?? 0,
        priceBeforeDiscount:
          r.priceBeforeDiscount !== undefined ? amount(r.priceBeforeDiscount) : null,
        stock: r.stock ?? null,
        inStock: r.inStock ?? null,
        preOrder: Boolean(r.isPreOrder),
      })),
    },
  };
}

export function registerVariantTools(): void {
  defineTool(
    'get_product_variants',
    {
      description:
        'List every variant (model) of a Shopee product with its model ID, name, price, and whether it is in stock. ' +
        'add_to_cart needs the model ID for a listing with variants. Set includeStock=true for exact stock counts. ' +
        'That is slower, because Shopee reveals counts one variant at a time. Add `match` to look up only the ' +
        'variants the question is about.',
      inputSchema: {
        ...productArgs,
        match: z
          .string()
          .optional()
          .describe(
            'With includeStock: only look up variants whose name contains this text, e.g. "65W". ' +
              'Each lookup costs a round trip, so this is much faster when the question is about ' +
              'one option. Every variant is still listed.',
          ),
        includeStock: z
          .boolean()
          .default(false)
          .describe(
            'Fetch exact per-variant stock counts. Off by default because it costs a round trip ' +
              'per variant; when off, each variant is reported as in/out of stock.',
          ),
      },
      outputSchema: {
        title: z.string(),
        currency: z.string(),
        tiers: z.array(z.string()),
        variants: z.array(
          z.object({
            modelId: z.string(),
            name: z.string(),
            price: z.number(),
            priceBeforeDiscount: z.number().nullable(),
            stock: z.number().nullable(),
            inStock: z.boolean().nullable(),
            preOrder: z.boolean(),
          }),
        ),
      },
      annotations: READ_ONLY,
    },
    async ({ includeStock, match, ...product }) => {
      const { shopId: sid, itemId: iid } = requireProductIds(product);
      return cached(['variants', sid, iid, includeStock, match ?? ''], async () => {
        const pageUrl = oranzeUrl(`/product/${sid}/${iid}`);

        const { data, stockByName, wanted } = includeStock
          ? await lookUpStock(pageUrl, match)
          : {
              data: await oranzeCapture<PdpResponse>(pageUrl, 'pdp/get_pc'),
              stockByName: undefined,
              wanted: 0,
            };

        const item = data?.data?.item;
        if (!item) {
          throw new ToolError('Could not read product data. Check the shopId/itemId or URL.');
        }

        const rows = buildVariantRows(item.models, stockByName);
        const tiers = optionTiers(item);
        if (rows.length === 0 || tiers.length === 0) {
          return {
            text:
              `📦 **${item.title}**\n\nThis listing has no variants. It is sold as a single option.\n` +
              `Use get_product_detail for its price and stock.`,
            data: {
              title: item.title,
              currency: item.currency || CURRENCY,
              tiers: tiers.map((t) => t.name),
              variants: [],
            },
          };
        }

        return variantReport(item, rows, { includeStock, wanted, match });
      });
    },
  );
}
