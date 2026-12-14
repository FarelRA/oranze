import type { Page } from 'playwright-core';
import { z } from 'zod';
import { checkOranzeJson, OranzeAPIError, oranzeCaptureAll, oranzeUrl } from '../api/client.js';
import type { PdpResponse } from '../api/types/product.js';
import type { RatingsResponse } from '../api/types/reviews.js';
import { waitForCollected } from '../browser/capture.js';
import type { CollectedResponse } from '../browser/capture.js';
import { BASE_URL } from '../browser/config.js';
import { cached } from '../utils/cache.js';
import { formatCount } from '../utils/format.js';
import {
  formatReview,
  REVIEW_FILTERS,
  REVIEWS_PER_PAGE,
  starBreakdown,
} from './reviews/format.js';
import type { ReviewFilter } from './reviews/format.js';
import { defineTool, productArgs, READ_ONLY, requireProductIds } from './shared.js';


const RATINGS_API = 'item/get_ratings';

const isRatings = (c: CollectedResponse): boolean => c.url.includes(RATINGS_API);

/**
 * Click one of the rating-overview filter chips ("5 star (41,7k)", "With Media", …).
 * Stars match on the leading digit and the two content filters on keywords in
 * the storefront languages we support, so it works whatever the UI language.
 */
export async function clickFilter(page: Page, filter: ReviewFilter): Promise<boolean> {
  return page.evaluate((f: string) => {
    const chips = Array.from(
      document.querySelectorAll<HTMLElement>('.product-rating-overview__filter'),
    );
    // Labels are lower-cased up front: a named helper here would break under
    // tsx, whose __name wrapper doesn't exist inside the page.
    const labelled = chips.map((c) => ({ c, t: (c.textContent || '').trim().toLowerCase() }));
    let hit: { c: HTMLElement; t: string } | undefined;
    if (/^[1-5]$/.test(f)) hit = labelled.find((x) => x.t.startsWith(`${f} `));
    else if (f === 'with_comments')
      hit = labelled.find((x) => /comment|komentar|comentário|comentarios|bình luận|คอมเมนต์|評論|评论/.test(x.t));
    else if (f === 'with_media')
      hit = labelled.find((x) => /media|mídia|foto|hình ảnh|รูปภาพ|สื่อ|照片|相片/.test(x.t));
    const chip = hit?.c;
    if (!chip) return false;
    chip.click();
    return true;
  }, filter);
}

export async function clickNextPage(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const next = document.querySelector<HTMLButtonElement>(
      '.product-ratings__page-controller .shopee-icon-button--right',
    );
    if (!next || next.disabled) return false;
    next.click();
    return true;
  });
}

export function registerReviewTools(): void {
  defineTool(
    'get_product_reviews',
    {
      description:
        'Read buyer reviews of a Shopee product: the rating summary (reviews per star, and how many have comments ' +
        `or media) and a page of ${REVIEWS_PER_PAGE} reviews, each with stars, the variant bought, the comment, and ` +
        'any seller reply. Filter by star rating, or to reviews with comments or with media. Slower than ' +
        "get_product_detail, because it scrolls to the reviews and clicks through Shopee's review pages. " +
        'The result ends with a next-page hint when more reviews exist.',
      inputSchema: {
        ...productArgs,
        filter: z
          .enum(REVIEW_FILTERS)
          .default('all')
          .describe(
            '"all", a star rating "1"-"5", "with_comments", or "with_media" (default: all)',
          ),
        page: z
          .number()
          .int()
          .min(1)
          .default(1)
          .describe(`Review page (${REVIEWS_PER_PAGE} reviews each; default: 1)`),
      },
      outputSchema: {
        product: z.object({
          itemId: z.string(),
          url: z.string(),
          title: z.string().nullable(),
        }),
        filter: z.string(),
        page: z.number(),
        reachedPage: z.number(),
        summary: z
          .object({
            total: z.number(),
            byStar: z.array(
              z.object({ star: z.number(), count: z.number(), percent: z.number() }),
            ),
            withComments: z.number().nullable(),
            withMedia: z.number().nullable(),
          })
          .nullable(),
        reviews: z.array(
          z.object({
            index: z.number(),
            stars: z.number(),
            author: z.string(),
            date: z.string(),
            variant: z.string().nullable(),
            comment: z.string(),
            sellerReply: z.string().nullable(),
            likes: z.number(),
            images: z.array(z.string()),
            videos: z.array(z.unknown()),
          }),
        ),
      },
      annotations: READ_ONLY,
    },
    async ({ filter, page, ...product }) => {
      const ids = requireProductIds(product);
      return cached(['reviews', ids.shopId, ids.itemId, filter, page], async () => {
        const pageUrl = oranzeUrl(`/product/${ids.shopId}/${ids.itemId}`);
        const { last, reachedPage, title, notes: reviewNotes } = await oranzeCaptureAll(pageUrl, {
          apiMatches: [RATINGS_API, 'pdp/get_pc'],
          // Reviews are lazy-loaded when their section scrolls into view.
          until: { done: (c) => c.some(isRatings), timeoutMs: 30000, scrollPx: 800 },
          interact: async (p, got) => {
            const count = (): number => got.filter(isRatings).length;
            const notes: string[] = [];
            if (!count()) {
              const pcLoaded = got.some((c) => c.url.includes('pdp/get_pc'));
              if (!pcLoaded) {
                throw new OranzeAPIError(
                  'Reviews never loaded on the product page. Check the IDs, or retry. Shopee loads reviews only as the page scrolls.',
                );
              }
              notes.push('No reviews were loaded for this product (it may have none).');
              return {
                last: undefined as RatingsResponse | undefined,
                title: (got.find((c) => c.url.includes('pdp/get_pc'))?.json as PdpResponse | undefined)?.data?.item?.title,
                reachedPage: 1,
                notes,
              };
            }

            if (filter !== 'all') {
              const before = count();
              // No fresh response means the filter didn't take, so don't pass off the
              // unfiltered page as filtered.
              const applied =
                (await clickFilter(p, filter)) &&
                (await waitForCollected(got, () => count() > before, 12000));
              if (!applied) {
                notes.push(
                  `The "${filter}" review filter was not available on this product (there may be no such reviews); showing unfiltered reviews.`,
                );
              }
            }

            let reachedPage = 1;
            for (let n = 2; n <= page; n++) {
              const before = count();
              if (!(await clickNextPage(p))) break;
              if (!(await waitForCollected(got, () => count() > before, 12000))) break;
              reachedPage = n;
            }

            const last = got.filter(isRatings).at(-1)?.json as RatingsResponse;
            await checkOranzeJson(last, RATINGS_API);
            const title = (got.find((c) => c.url.includes('pdp/get_pc'))?.json as PdpResponse | undefined)
              ?.data?.item?.title;
            return { last, reachedPage, title, notes };
          },
        });

        const ratings = last?.data?.ratings ?? [];
        const summary = last?.data?.item_rating_summary;
        const reviewData = ratings.map((r, i) => ({
          index: (reachedPage - 1) * REVIEWS_PER_PAGE + i + 1,
          stars: r.rating_star,
          author: r.anonymous || !r.author_username ? 'Anonymous' : r.author_username,
          date: new Date(r.ctime * 1000).toISOString().slice(0, 10),
          variant: r.product_items?.[0]?.model_name ?? null,
          comment: (r.comment ?? '').replace(/\s+/g, ' ').trim(),
          sellerReply: r.ItemRatingReply?.comment?.replace(/\s+/g, ' ').trim() || null,
          likes: r.like_count ?? 0,
          images: r.images ?? [],
          videos: r.videos ?? [],
        }));
        const byStarTotal = summary?.rating_count.reduce((a, n) => a + (n || 0), 0) ?? 0;
        const summaryData = summary
          ? {
              total: summary.rating_total,
              byStar: [5, 4, 3, 2, 1].map((star) => {
                const count = summary.rating_count[star - 1] ?? 0;
                return {
                  star,
                  count,
                  percent: byStarTotal > 0 ? Number(((count / byStarTotal) * 100).toFixed(1)) : 0,
                };
              }),
              withComments: summary.rcount_with_context ?? null,
              withMedia: summary.rcount_with_media ?? null,
            }
          : null;
        const lines: string[] = [
          ...(reviewNotes ?? []).map((n: string) => `ℹ️ ${n}`),
          `💬 **Reviews** for ${title ? `"${title}"` : `product \`${ids.itemId}\``}`,
        ];
        if (summary) {
          lines.push(`📊 ${formatCount(summary.rating_total)} ratings | ${starBreakdown(summary)}`);
          const extras = [
            summary.rcount_with_context !== undefined
              ? `${formatCount(summary.rcount_with_context)} with comments`
              : '',
            summary.rcount_with_media !== undefined
              ? `${formatCount(summary.rcount_with_media)} with media`
              : '',
          ].filter(Boolean);
          if (extras.length) lines.push(`   ${extras.join(' | ')}`);
        }
        lines.push(`🔎 Filter: ${filter} | Page ${reachedPage}`, '');

        if (ratings.length === 0) {
          lines.push('No reviews match this filter.');
        } else {
          ratings.forEach((r, i) => {
            lines.push(formatReview(r, (reachedPage - 1) * REVIEWS_PER_PAGE + i + 1));
            if (i < ratings.length - 1) lines.push('');
          });
        }

        if (reachedPage < page) {
          lines.push(
            '',
            `⚠️ Only reached page ${reachedPage} of the ${page} requested. There are no more reviews.`,
          );
        } else if (
          last?.data?.has_more !== false && ratings.length === REVIEWS_PER_PAGE
        ) {
          lines.push('', `📄 Use page=${page + 1} for more.`);
        }
        lines.push('', `🔗 ${BASE_URL}/product/${ids.shopId}/${ids.itemId}`);

        return {
          text: lines.join('\n'),
          data: {
            product: {
              itemId: ids.itemId,
              url: `${BASE_URL}/product/${ids.shopId}/${ids.itemId}`,
              title: title ?? null,
            },
            filter,
            page,
            reachedPage,
            summary: summaryData,
            reviews: reviewData,
          },
        };
      });
    },
  );
}
