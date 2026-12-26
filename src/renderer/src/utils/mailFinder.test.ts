import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The extension's scripts are plain files without exports.
const source = readFileSync('chrome-island-bridge/mail-finder.js', 'utf8');
const { findCode, findLink, htmlToText } = new Function(
  `${source}; return { findCode, findLink, htmlToText };`,
)() as Record<'findCode' | 'findLink' | 'htmlToText', (text: string) => string | null>;

const codes: [string, string][] = [
  ['For  your ID 349759 , the OTP is HT34Y2', 'HT34Y2'],
  ['Your OTP for ID 349759 is HT34Y2', 'HT34Y2'],
  ['User ID: 349759\nOTP: HT34Y2', 'HT34Y2'],
  ['HT34Y2 is your OTP for ID 349759', 'HT34Y2'],
  ['Here is the Steam Guard code you need to login to account player11:\n\nR5TYF\n\nThis email was generated', 'R5TYF'],
  ['Here is the code you need to login to account PLAYER11:\n\nKXBDF\n\nThe Steam Support Team', 'KXBDF'],
  ['884213 is your verification code. It expires in 10 minutes.', '884213'],
  ['OTP for transaction of INR 2500.00 at SHOP on card ending 1234 is 884213. Call 18001234567 if not you.', '884213'],
  ['Your OTP for Rs 2500 at SHOP is 884213', '884213'],
  ['Use the code below to sign in\n\n482 913\n\nIt is valid for 3600 seconds', '482913'],
  ['G-482913 is your Google verification code', '482913'],
  ['Your confirmation code to log in is ABC-12D.', 'ABC-12D'],
  ['Verification code\n4\n8\n2\n9\n1\n3\nIf this was not you, ignore it', '482913'],
  ['Order 5551234. To verify it is you, enter this code: 482913', '482913'],
];

const noCodes = [
  'Your order 349759 has shipped. Sign in to follow it.',
  'Use code SAVE20 at checkout for 20% off. Sign in to shop.',
  'Your promo code is WINTER25. Log in now.',
  'Verify your email address. Our office: Delhi, PIN code 110001. Copyright 2026',
  'Your booking code is XK4P2Q. Sign in to manage it.',
  'Your login code is 111222. Your backup code is 333444.',
  'Never share your OTP with anyone. Call 18001234 for help.',
  'Your user ID is 349759. You asked for an OTP.',
];

test('the code is what the email calls the code', () => {
  for (const [mail, code] of codes) assert.equal(findCode(mail), code, mail);
});

test('no button for other numbers, or when it is unclear', () => {
  for (const mail of noCodes) assert.equal(findCode(mail), null, mail);
});

const a = (href: string, label: string) => `<td><a class="b" href="${href}">${label}</a></td>`;

test('the code is found in the page an email really is', () => {
  const mail = `<head><style>.a1234{color:#349759}</style></head><p>For your ID 349759, the OTP&nbsp;is</p>
    <table><tr><td style="font-size:32px"><b>HT34Y2</b></td></tr></table><p>Valid for 10&#160;minutes.</p>`;
  assert.equal(findCode(htmlToText(mail)!), 'HT34Y2');
});

test('the link is the one thing the email asks for', () => {
  const verify = 'https://github.com/verify?a=1&amp;b=2';
  const footer = a('https://github.com/login', 'Sign in') + a('https://x.example/u', 'Unsubscribe');
  assert.equal(findLink(a(verify, '<span>Verify email</span>') + footer), 'https://github.com/verify?a=1&b=2');
  assert.equal(findLink(a(verify, 'Verify email') + a(verify, 'Confirm here')), 'https://github.com/verify?a=1&b=2');
  assert.equal(findLink(a('https://s.example/r', 'Reset your password') + footer), 'https://s.example/r');
  assert.equal(findLink(a('https://s.example/i', '<img src="x" alt="Sign in">')), 'https://s.example/i');
  const wrapped = 'https://www.google.com/url?q=https://s.example/v%3Fk%3D1&amp;source=gmail';
  assert.equal(findLink(a(wrapped, 'Verify')), 'https://s.example/v?k=1');
});

test('no link button for newsletters, unclear or unsafe links', () => {
  for (const mail of [
    a('https://shop.example/sale', 'Shop now') + a('https://shop.example/u', 'Unsubscribe'),
    a('https://a.example/1', 'Verify email') + a('https://b.example/2', 'Confirm phone'),
    a('http://a.example/1', 'Verify email'),
    a('https://github.com@evil.example/', 'Verify email'),
    a('javascript:alert(1)', 'Verify email'),
    a('https://a.example/no', "This wasn't me, sign in"),
    '',
  ]) {
    assert.equal(findLink(mail), null, mail);
  }
});
