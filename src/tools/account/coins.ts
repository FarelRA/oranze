import { z } from 'zod';
import { collectedJson, OranzeAPIError, oranzeCaptureAll, oranzeUrl } from '../../api/client.js';
import { formatCount, formatDateTime } from '../../utils/format.js';
import { ACCOUNT_READ, defineTool } from '../shared.js';

export function registerGetCoins(): void {
  defineTool(
    'get_coins',
    {
      description:
        'Your Shopee Coins balance and your 10 most recent coin transactions.',
      inputSchema: {},
      outputSchema: {
        balance: z.number(),
        transactions: z.array(
          z.object({
            amount: z.number(),
            label: z.string().nullable(),
            date: z.string().nullable(),
          }),
        ),
      },
      annotations: ACCOUNT_READ,
    },
    async () => {
      const { summary, tx } = await oranzeCaptureAll(oranzeUrl('/user/coin'), {
        apiMatches: ['coin/get_user_coins_summary', 'coin/get_user_coin_transaction_list'],
        until: { done: (c) => c.length >= 2, timeoutMs: 20000 },
        interact: async (_page, got) => ({
          summary: await collectedJson<{
            data?: { coin_info?: { available_amount?: number; fe_available_amount?: number } };
          }>(got, 'get_user_coins_summary', {
            orThrow: new OranzeAPIError('Your coin balance did not load. Retry in a moment.'),
          }),
          tx:
            (
              await collectedJson<{
                data?: {
                  coin_transactions?: Array<{
                    ctime?: number;
                    amount?: number;
                    name?: string;
                    reason?: string;
                  }> | null;
                };
              }>(got, 'get_user_coin_transaction_list')
            )?.data?.coin_transactions ?? [],
        }),
      });
      // `fe_available_amount` is the display value; fall back to the raw field,
      // which (like prices) is assumed to be ×100000.
      const info = summary.data?.coin_info;
      const balance = info?.fe_available_amount ?? (info?.available_amount ?? 0) / 100000;
      const lines = [`🪙 **Shopee Coins:** ${formatCount(balance)}`];
      if (tx.length) {
        lines.push('', '**Recent transactions:**');
        for (const t of tx.slice(0, 10)) {
          const amt = (t.amount ?? 0) / 100000;
          lines.push(
            `  • ${amt > 0 ? '+' : ''}${formatCount(amt)}${t.name || t.reason ? ` · ${t.name ?? t.reason}` : ''}${t.ctime ? ` (${formatDateTime(t.ctime)})` : ''}`,
          );
        }
      } else {
        lines.push('No coin transactions yet.');
      }
      return {
        text: lines.join('\n'),
        data: {
          balance,
          transactions: tx.slice(0, 10).map((t) => ({
            amount: (t.amount ?? 0) / 100000,
            label: t.name ?? t.reason ?? null,
            date: t.ctime ? new Date(t.ctime * 1000).toISOString() : null,
          })),
        },
      };
    },
  );
}
