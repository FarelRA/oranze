import { z } from 'zod';
import { oranzeCapture, oranzeUrl } from '../api/client.js';
import type { PdpResponse } from '../api/types/product.js';
import { BASE_URL } from '../browser/config.js';
import { cached } from '../utils/cache.js';
import { ToolError } from '../utils/errors.js';
import { formatComparison } from './product/compare.js';
import { formatProduct, productShape, summarizeProduct } from './product/summary.js';
import {
  defineTool,
  parseProductRef,
  productArgs,
  READ_ONLY,
  requireProductIds,
} from './shared.js';
import type { ProductIds } from './shared.js';


function fetchProduct({ shopId, itemId }: ProductIds) {
  return cached(['product', shopId, itemId], async () => {
    const pageUrl = oranzeUrl(`/product/${shopId}/${itemId}`);
    const { data } = await oranzeCapture<PdpResponse>(pageUrl, 'pdp/get_pc');
    if (!data?.item || !data.product_price) {
      throw new ToolError('Could not read product data. Check the shopId/itemId or URL.');
    }
    const summary = summarizeProduct(data);
    return { text: formatProduct(data, summary), data: summary };
  });
}

export function registerProductTools(): void {
  defineTool(
    'compare_products',
    {
      description:
        'Compare 2-5 Shopee products side by side: price, voucher price, discount, rating, units sold, stock, shop and shipping, ' +
        'and which is cheapest. Products load in parallel tabs, each with its own page load.',
      inputSchema: {
        products: z
          .array(z.string())
          .min(2)
          .max(5)
          .describe(
            `The products, each as a product URL or "shopId/itemId", e.g. ["78730497/47060432055", "${BASE_URL}/product/1/2"]`,
          ),
      },
      outputSchema: { products: z.array(z.object(productShape)) },
      annotations: READ_ONLY,
    },
    async ({ products }) => {
      const settled = await Promise.allSettled(
        products.map(async (ref) => {
          const parsed = parseProductRef(ref);
          if (!parsed) {
            throw new ToolError(`"${ref}" is not a product URL or a "shopId/itemId" pair.`);
          }
          return fetchProduct(parsed);
        }),
      );
      const summaries = settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value.data] : []));
      const skipped = settled.flatMap((s, i) =>
        s.status === 'rejected' ? [`"${products[i]}" (${s.reason instanceof Error ? s.reason.message : String(s.reason)})`] : [],
      );
      if (summaries.length < 2) {
        const first = settled.find((s) => s.status === 'rejected');
        throw first && first.status === 'rejected'
          ? first.reason
          : new ToolError('Could not read at least two of the products to compare.');
      }
      const note = skipped.length ? `ℹ️ Skipped ${skipped.join('; ')}.\n\n` : '';
      return { text: note + formatComparison(summaries), data: { products: summaries } };
    },
  );

  defineTool(
    'get_product_detail',
    {
      description:
        'Get one Shopee product: title, price, discount, voucher price, brand, condition, category, rating, stock, specs, ' +
        'shipping (origin, fee, free-shipping threshold, delivery estimate), a seller summary, and the full description text. ' +
        'Pass shopId and itemId from search_products, or a product URL. For per-variant prices, use get_product_variants.',
      inputSchema: productArgs,
      outputSchema: productShape,
      annotations: READ_ONLY,
    },
    (args) => fetchProduct(requireProductIds(args)),
  );
}
