import { z } from 'zod';
import { oranzeCapture, oranzeUrl } from '../../api/client.js';
import { CURRENCY } from '../../browser/config.js';
import { amount, formatCount, formatDateTime, formatPrice } from '../../utils/format.js';
import { ACCOUNT_READ, defineTool, limitArg } from '../shared.js';

export interface WalletVoucher {
  voucher_code?: string;
  min_spend?: number;
  discount_value?: number;
  discount_percentage?: number;
  discount_cap?: number;
  reward_percentage?: number;
  reward_cap?: number;
  reward_type?: number;
  end_time?: number;
  shop_name?: string | null;
  icon_text?: string | null;
  percentage_used?: number | null;
}

/** "Rp10.000 off" / "8% off (max Rp1.000.000)" / "8% coins cashback". */
export function voucherBenefit(v: WalletVoucher, currency: string = CURRENCY): string {
  if (v.discount_value) return `${formatPrice(v.discount_value, currency)} off`;
  if (v.discount_percentage) {
    return `${v.discount_percentage}% off${v.discount_cap ? ` (max ${formatPrice(v.discount_cap, currency)})` : ''}`;
  }
  if (v.reward_percentage) {
    return `${v.reward_percentage}% coins cashback${v.reward_cap ? ` (max ${formatCount(v.reward_cap / 100000)} coins)` : ''}`;
  }
  return 'Discount';
}

export function voucherTerms(v: WalletVoucher, currency: string = CURRENCY): string[] {
  return [
    v.min_spend ? `min. spend ${formatPrice(v.min_spend, currency)}` : 'no min. spend',
    v.end_time ? `until ${formatDateTime(v.end_time)}` : '',
    v.percentage_used ? `${v.percentage_used}% used up` : '',
  ].filter(Boolean);
}

export function formatVoucher(
  v: WalletVoucher,
  index: number,
  currency: string = CURRENCY,
): string {
  const scope = v.shop_name || v.icon_text || 'Shopee';
  return `${index}. **${voucherBenefit(v, currency)}** · ${scope}${v.voucher_code ? ` | \`${v.voucher_code}\`` : ''}\n   ${voucherTerms(v, currency).join(' | ')}`;
}

export function registerGetMyVouchers(): void {
  defineTool(
    'get_my_vouchers',
    {
      description:
        'Vouchers saved in your voucher wallet: benefit, where it applies, minimum spend, expiry, and the voucher code to use at checkout.',
      inputSchema: {
        limit: limitArg(50, 20, 'vouchers'),
      },
      outputSchema: {
        vouchers: z.array(
          z.object({
            code: z.string().nullable(),
            benefit: z.string(),
            scope: z.string(),
            minSpend: z.number().nullable(),
            expiresAt: z.string().nullable(),
            percentUsed: z.number().nullable(),
          }),
        ),
      },
      annotations: ACCOUNT_READ,
    },
    async ({ limit }) => {
      const data = await oranzeCapture<{
        error?: number;
        error_msg?: string;
        data?: { user_voucher_list?: WalletVoucher[] | null };
      }>(
        oranzeUrl('/user/voucher-wallet'),
        // The v2 list, not the v4 `get_user_voucher_list_meta` fired just before it.
        'api/v2/voucher_wallet/get_user_voucher_list',
      );
      const list = (data.data?.user_voucher_list ?? []).slice(0, limit);
      const voucherData = list.map((v) => ({
        code: v.voucher_code ?? null,
        benefit: voucherBenefit(v),
        scope: v.shop_name || v.icon_text || 'Shopee',
        minSpend: amount(v.min_spend),
        expiresAt: v.end_time ? new Date(v.end_time * 1000).toISOString() : null,
        percentUsed: v.percentage_used ?? null,
      }));
      if (list.length === 0) {
        return { text: '🎟 Your voucher wallet is empty.', data: { vouchers: voucherData } };
      }
      return {
        text: [`🎟 **Your vouchers** (${list.length} shown)`, '']
          .concat(list.map((v, i) => formatVoucher(v, i + 1)))
          .join('\n'),
        data: { vouchers: voucherData },
      };
    },
  );
}
