import { BASE_URL } from '../../browser/config.js';
import { voucherBenefit, voucherTerms } from '../account/vouchers.js';
import type { WalletVoucher } from '../account/vouchers.js';

interface ShopVoucher extends WalletVoucher {
  promotionid: number;
  voucher_code: string;
  is_claimed_before?: boolean;
}

export interface ShopTabResponse {
  data?: {
    decoration?: Array<{ shop_voucher?: { voucher_list?: ShopVoucher[] | null } | null }> | null;
  };
}

export function shopVouchersFrom(tab: ShopTabResponse): ShopVoucher[] {
  return (tab.data?.decoration ?? []).flatMap((d) => d.shop_voucher?.voucher_list ?? []);
}

export function formatShopVouchers(shopId: string, vouchers: ShopVoucher[]): string {
  if (vouchers.length === 0) return `🎟 Shop \`${shopId}\` has no claimable vouchers right now.`;
  const lines = [`🎟 **Vouchers from shop \`${shopId}\`**`, ''];
  vouchers.forEach((v, i) => {
    const meta = [...voucherTerms(v), ...(v.is_claimed_before ? ['✅ claimed'] : [])];
    lines.push(
      `${i + 1}. **${voucherBenefit(v)}** | code \`${v.voucher_code}\``,
      `   ${meta.join(' | ')}`,
    );
  });
  lines.push('', `🔗 ${BASE_URL}/shop/${shopId}`);
  return lines.join('\n');
}

/** Buttons on a shop's voucher strip read "Claim" until claimed, then "Use". */
export const VOUCHER_BUTTON =
  '^(claim|klaim|simpan|resgatar|เก็บ|บันทึก|use|pakai|gunakan|usar|ใช้|dùng|領取|使用)$';

export const VOUCHER_CLAIM = '^(claim|klaim|simpan|resgatar|เก็บ|บันทึก|領取)$';

