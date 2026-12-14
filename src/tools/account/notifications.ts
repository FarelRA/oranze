import { z } from 'zod';
import { collectedJson, oranzeCaptureAll, oranzeUrl } from '../../api/client.js';
import type { CollectedResponse } from '../../browser/capture.js';
import { BASE_URL } from '../../browser/config.js';
import { formatDateTime } from '../../utils/format.js';
import { ACCOUNT_READ, defineTool, limitArg } from '../shared.js';

/** Notification page tab → Shopee's `action_cate`. */
export const NOTIFICATION_TABS: Record<string, { path: string; cate: number }> = {
  order: { path: 'order', cate: 4 },
  promotion: { path: 'promotion', cate: 1 },
  shopee: { path: 'shopee', cate: 6 },
};

export interface NotificationAction {
  title?: string;
  content?: string;
  createtime?: number;
  id_info?: { orderid?: number | null } | null;
}

/** Shopee hex-encodes notification text (UTF-8) and embeds light HTML. */
export function decodeNotificationText(hex: string | undefined): string {
  if (!hex) return '';
  let s = hex;
  if (/^[0-9a-f]+$/i.test(hex) && hex.length % 2 === 0) {
    s = Buffer.from(hex, 'hex').toString('utf8');
  }
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatNotification(a: NotificationAction, index: number): string {
  const title = decodeNotificationText(a.title);
  const body = decodeNotificationText(a.content);
  const when = a.createtime ? formatDateTime(a.createtime) : '';
  const order = a.id_info?.orderid ? ` | order \`${a.id_info.orderid}\`` : '';
  const link = a.id_info?.orderid
    ? ` | 🔗 ${BASE_URL}/user/purchase/order/${a.id_info.orderid}`
    : '';
  return `${index}. ${title ? `**${title}**` : ''}${when ? ` (${when})` : ''}${order}${link}\n   ${body}`;
}

export function registerGetNotifications(): void {
  defineTool(
    'get_notifications',
    {
      description:
        'Your Shopee notifications: order updates, promotions, or Shopee updates.',
      inputSchema: {
        category: z
          .enum(['order', 'promotion', 'shopee'])
          .default('order')
          .describe('Notification tab (default: order)'),
        limit: limitArg(10,  'notifications'),
      },
      outputSchema: {
        category: z.string(),
        notifications: z.array(
          z.object({
            title: z.string(),
            body: z.string(),
            date: z.string().nullable(),
            orderId: z.string().nullable(),
            orderUrl: z.string().nullable(),
          }),
        ),
      },
      annotations: ACCOUNT_READ,
    },
    async ({ category, limit }) => {
      const fetchTab = async (cat: string): Promise<NotificationAction[]> => {
        const tab = NOTIFICATION_TABS[cat];
        const isTab = (c: CollectedResponse): boolean =>
          c.url.includes('notification/get_notifications') &&
          c.url.includes(`action_cate=${tab.cate}`);
        const res = await oranzeCaptureAll(oranzeUrl(`/user/notifications/${tab.path}`), {
          apiMatches: ['notification/get_notifications'],
          interact: (_page, got) =>
            collectedJson<{ data?: { actions?: NotificationAction[] | null } }>(got, isTab, {
              timeoutMs: 20000,
            }).catch(() => undefined),
        }).catch(() => undefined);
        return (res as { data?: { actions?: NotificationAction[] | null } } | undefined)?.data?.actions ?? [];
      };
      let actions = (await fetchTab(category)).slice(0, limit);
      const notes: string[] = [];
      if (actions.length === 0) {
        // Broaden: the requested tab may be empty while others are not.
        for (const other of Object.keys(NOTIFICATION_TABS).filter((c) => c !== category)) {
          const more = await fetchTab(other);
          if (more.length) {
            actions = more.slice(0, limit);
            notes.push(`No ${category} notifications; showing recent ${other} notifications instead.`);
            break;
          }
        }
      }
      const notificationData = actions.map((a) => ({
        title: decodeNotificationText(a.title),
        body: decodeNotificationText(a.content),
        date: a.createtime ? new Date(a.createtime * 1000).toISOString() : null,
        orderId: a.id_info?.orderid ? String(a.id_info.orderid) : null,
        orderUrl: a.id_info?.orderid
          ? `${BASE_URL}/user/purchase/order/${a.id_info.orderid}`
          : null,
      }));
      const noteText = notes.length ? `${notes.map((n) => `ℹ️ ${n}`).join('\n')}\n\n` : '';
      if (actions.length === 0) {
        return {
          text: `${noteText}🔔 No ${category} notifications.`,
          data: { category, notifications: notificationData },
        };
      }
      return {
        text:
          noteText +
          [`🔔 **${category.charAt(0).toUpperCase() + category.slice(1)} notifications**`, '']
            .concat(actions.map((a, i) => formatNotification(a, i + 1)))
            .join('\n'),
        data: { category, notifications: notificationData },
      };
    },
  );
}
