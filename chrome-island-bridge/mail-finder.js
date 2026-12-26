// Finds what an email wants done: its one-time code and its one main link.
//
// The code: a number alone means nothing, it has to be what the words
// "OTP", "verification code" and the like point at, and nothing else may lay claim to it.
// shortcut: knows English wording only, other languages get no button

const CODE_LABEL =
  /\b(?:otp|one[- ]time (?:password|passcode|pin|code)|passcode|(?:login|security|verification) pin|(?<!\b(?:promo|promotional|coupon|discount|voucher|gift|referral|invite|invitation|zip|postal|pin|area|country|error|source|qr|bar|product|tracking|booking|dress)[ -])code)\b/gi;
const SIGN_IN_MAIL =
  /\botp\b|one[- ]time|passcode|verif|log(?:ging)?[ -]?in|sign(?:ing)?[ -]?in|authenticat|two[- ]factor|2-step|2fa|security code|steam guard|confirm (?:your|it)|reset/i;
const TOKEN =
  /(?<![\w.,@/#&=+$€£₹-])(?:[A-Z]-)?((?<!\d[ -])\d{3}[ -]\d{3}(?![ -]\d)|[A-Z0-9]{3}-[A-Z0-9]{3}|[A-Za-z0-9]{4,10})(?![\w@/%-]|[.,:]\d)/g;
const OTHER_NUMBER_BEFORE =
  /(?:\b(?:id|order|invoice|ref|reference|ticket|case|phone|call|transaction|txn|booking|amount|version|ending(?: in| with)?|zip|pin code)\b(?: (?:no\.?|number))?(?: is)?[ \t]*[:#-]?|\b(?:account|a\/c|card)(?: (?:no\.?|number)(?: is)?[ \t]*:?)?|\b(?:rs|inr|usd|eur|gbp)\b\.?)[ \t]*$/i;
const OTHER_NUMBER_AFTER = /^\s*(?:seconds?|minutes?|mins?|hours?|days?|points?|people|usd|inr|eur|gbp)\b/i;
const OFFER_NEARBY = /% off|\bcheckout\b|\bdiscount\b|\bsave\b|\boffer\b/i;
const NAMED_AFTERWARDS = new RegExp(
  `^\\s*(?:is|as|[-–:])\\s+(?:your|the|an?)\\s+(?:[\\w'-]+\\s+){0,4}?${CODE_LABEL.source}`,
  'i',
);

function rateCode(text, code, start, end) {
  const hasDigit = /\d/.test(code);
  if (!hasDigit && !/^[A-Z]{4,8}$/.test(code)) return 0;
  if (/^(?:19|20)\d\d$/.test(code)) return 0;
  const before = text.slice(Math.max(0, start - 300), start);
  const after = text.slice(end, end + 80);
  if (OTHER_NUMBER_BEFORE.test(before) || OTHER_NUMBER_AFTER.test(after)) return 0;
  if (OFFER_NEARBY.test(before.slice(-80) + after)) return 0;
  if (hasDigit && NAMED_AFTERWARDS.test(after)) return 4;

  const label = [...before.matchAll(CODE_LABEL)].pop();
  if (!label) return 0;
  const between = before.slice(label.index + label[0].length);
  const endsHere = /^[ \t]*(?:[.!]?[ \t]*(?:\n|$)|\.\s)/.test(after);
  const sameSentence = !/[.!?]\s+[A-Z]/.test(between);
  if (sameSentence && /(?:\bis|[:=–-])\s*$/.test(between) && (hasDigit || endsHere)) return 4;
  const alone = /\n[ \t]*$/.test(before) && /^[ \t]*(?:\n|$)/.test(after);
  if (alone && code === code.toUpperCase()) return hasDigit ? 3 : 2;
  const near = sameSentence && between.length <= 40;
  return near && hasDigit && code === code.toUpperCase() ? 2 : 0;
}

function findCode(rawText) {
  const text = String(rawText || '')
    .replace(/[\u00AD\u034F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    // "4 8 2 9 1 3": every character in a box of its own
    .replace(/(?<!\S)(?:[A-Z0-9]\s+){3,7}[A-Z0-9](?!\S)/g, (s) => (/\d/.test(s) ? s.replace(/\s+/g, '') : s));
  if (!SIGN_IN_MAIL.test(text)) return null;

  let best = null;
  let bestRating = 0;
  let unclear = false;
  for (const match of text.matchAll(TOKEN)) {
    const code = match[1];
    const rating = rateCode(text, code, match.index, match.index + match[0].length);
    if (rating > bestRating) {
      best = code;
      bestRating = rating;
      unclear = false;
    } else if (rating === 4 && bestRating === 4 && code !== best) {
      unclear = true; // two numbers are both called the code: better no button than the wrong one
    }
  }
  return best && !unclear ? best.replace(/^(\d{3})[ -](\d{3})$/, '$1$2') : null;
}

// ---------------------------------------------------------------- the link

// The first kind that is found wins: "Confirm email" counts for more than "Sign in" in the footer.
const LINK_KINDS = [
  /\b(?:verify|confirm|activate|validate)\b|\bcomplete (?:your )?(?:registration|sign[- ]?up)\b/i,
  /\b(?:reset|change|set|create)\b.{0,20}\bpassword\b/i,
  /\b(?:accept|join|view)\b.{0,25}\binvit(?:e|ation)\b|\bapprove\b|\bauthorize\b/i,
  /\b(?:sign|log)[ -]?in\b/i,
];
const NOT_THE_LINK =
  /unsubscribe|preferences|privacy|\bhelp\b|support|learn more|\bterms\b|(?:not|n't|wasn['’]t) (?:you|me)\b|secure (?:your|my) account|app ?store|google play/i;

function decodeHtml(text) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', zwnj: '', zwj: '' };
  return text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,6}));/gi, (all, hex, dec, name) => {
    if (name) return named[name.toLowerCase()] ?? all;
    const point = hex ? parseInt(hex, 16) : Number(dec);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
  });
}

function htmlToText(html) {
  return decodeHtml(
    html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/\s+/g, ' ')
      .replace(/<(?:br|hr)\b[^>]*>|<\/(?:p|div|td|th|tr|table|li|h[1-6])\s*>/gi, '\n')
      .replace(/<[^>]*>/g, ''),
  )
    .replace(/[ \t]*\n[ \t\n]*/g, '\n')
    .trim();
}

// Gmail sends links through a page of its own first.
function realLink(href) {
  try {
    const url = new URL(decodeHtml(href).trim());
    const inner = /(?:^|\.)google\.com$/.test(url.hostname) && url.pathname === '/url' ? url.searchParams.get('q') : '';
    const link = inner ? new URL(inner) : url;
    return link.protocol === 'https:' && !link.username && !link.password ? link.href : null;
  } catch {
    return null;
  }
}

function findLink(html) {
  const links = [];
  for (const [, attributes, inside] of String(html || '').matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attributes);
    const alt = [...inside.matchAll(/\balt\s*=\s*"([^"]*)"/gi)].map((m) => m[1]).join(' ');
    const label = htmlToText(inside).replace(/\s+/g, ' ').trim() || decodeHtml(alt).trim();
    const link = href && realLink(href[1] ?? href[2] ?? href[3]);
    // A button says what it does in a few words; a whole sentence is no button.
    if (link && label && label.length <= 45 && !/^https?:/i.test(label) && !NOT_THE_LINK.test(label)) {
      links.push({ label: label.toLowerCase(), link });
    }
  }
  for (const kind of LINK_KINDS) {
    const hits = links.filter(({ label }) => kind.test(label));
    if (hits.length === 0) continue;
    // The same button twice is fine, two different ones are not one clear link.
    const same = hits.every((h) => h.label === hits[0].label || h.link === hits[0].link);
    return same ? hits[0].link : null;
  }
  return null;
}
