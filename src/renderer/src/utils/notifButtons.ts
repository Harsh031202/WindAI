import type { NotificationItem } from '@shared/types';

/** Which buttons a notification gets. */
export function notifButtons(
  item: Pick<NotificationItem, 'canReply' | 'replyMeta' | 'mailCode' | 'mailLink'>,
  inlineReplies: boolean,
) {
  const chat = item.canReply ? item.replyMeta : undefined;
  const reply = Boolean(chat && inlineReplies);
  const markRead = Boolean(chat && chat.platform !== 'telegram');
  const code = item.mailCode || null;
  const site = siteOf(item.mailLink, code ? 16 : 22); // both have to fit side by side
  return { reply, markRead, code, site, any: reply || markRead || Boolean(code || site) };
}

/** The site a link really leads to. Its end says whose it is, so a long one is cut at the start. */
export function siteOf(link: string | null | undefined, max: number): string | null {
  if (!link || !URL.canParse(link)) return null;
  const site = new URL(link).hostname.replace(/^www\./, '');
  return site.length > max ? `…${site.slice(1 - max)}` : site;
}
