// Every email this app sends, as pure functions: input -> { subject, html, text }.
//
// Pure on purpose. Composition is the half of email that can be tested without
// a network, an API key, or a mailbox, so it lives apart from the transport
// (src/lib/email.js) exactly as composeNotification lives apart from web-push.
// test/email-templates.test.js holds them to it.
//
// ---- Why the HTML looks like 2004 ----
// Email clients are not browsers. Outlook renders through Word, Gmail strips
// <style> blocks in some contexts and rewrites classes, and nothing can be
// relied on beyond tables and inline styles. So: one 600px table, inline
// styles, no flexbox, no grid, no external CSS, no web fonts, no images.
//
// No images at all is a deliberate choice rather than a shortcut. Remote images
// are blocked by default in most clients, so a logo-led design renders as a
// broken box on first open, and the alternative (a base64 data URI) is dropped
// outright by Gmail. A wordmark set in system fonts always renders.
//
// ---- Copy ----
// Repo rule, same as the notification bodies in src/lib/campaigns.js: no em
// dashes. Subject lines stay under ~50 characters so they survive a phone's
// inbox list, and the preheader is the text a client previews next to the
// subject, so it must never be left to default to "View this email in...".

const BRAND = '#12294b';
const ACCENT = '#96bee6';
const INK = '#101d33';
const MUTED = '#5b6a80';
const PAGE = '#f4f6fa';
const EDGE = '#dde3ec';

/**
 * HTML-escape everything interpolated into a template. Vendor names, deal
 * titles and student names are all attacker-influenced text: a business that
 * applies as `<table>` must not be able to take the layout apart, and one that
 * applies with a quote character must not break out of an attribute.
 */
export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * The shared shell.
 *
 * @param {object} o
 * @param {string} o.title       the <h1> inside the card
 * @param {string} o.preheader   inbox preview text; never optional (see header)
 * @param {string} o.body        already-escaped HTML for the card's middle
 * @param {string} [o.footer]    small print under the card, already escaped
 *
 * The preheader div is hidden deliberately, and its contents must stay CLEAN.
 * Until Sept 2026 it was padded with '&#847;&zwnj;&nbsp;'.repeat(60) to stop
 * clients pulling body copy into the inbox preview. That put 180 zero-width
 * characters inside a display:none block on every email the app sent, which is
 * the signature of keyword obfuscation: Outlook scored it, told the reader
 * "invisible characters found in email", and filed the message as junk. Do not
 * reintroduce a padding run. Write a preheader that reads as a full sentence.
 *
 * Nothing in this shell emits an HTML comment either. Comments ship to the
 * recipient and are read by content filters; notes for us belong here instead.
 */
function layout({ title, preheader, body, footer = '' }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="light" />
<meta name="supported-color-schemes" content="light" />
<title>${esc(title)}</title>
</head>
<body style="margin:0;padding:0;background:${PAGE};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;height:0;width:0;">
${esc(preheader)}
</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${PAGE};">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">

  <tr><td style="padding:0 0 18px 0;text-align:center;">
    <span style="font-family:Helvetica,Arial,sans-serif;font-size:15px;font-weight:bold;letter-spacing:3px;color:${BRAND};">WEREWARDS</span>
  </td></tr>

  <tr><td style="background:#ffffff;border:1px solid ${EDGE};border-radius:12px;padding:32px;">
    <h1 style="margin:0 0 16px 0;font-family:Helvetica,Arial,sans-serif;font-size:22px;line-height:1.3;color:${INK};">${esc(title)}</h1>
    ${body}
  </td></tr>

  <tr><td style="padding:18px 8px 0 8px;font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:1.6;color:${MUTED};text-align:center;">
    ${footer}
  </td></tr>

</table>
</td></tr>
</table>
</body>
</html>`;
}

/** A paragraph in the card. `html` must already be escaped. */
function p(html, extra = '') {
  return `<p style="margin:0 0 14px 0;font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:${INK};${extra}">${html}</p>`;
}

/**
 * A "bulletproof" button: a padded table cell wrapping the anchor, not a styled
 * <a>. Outlook drops padding on inline anchors, which turns a call to action
 * into an unclickable coloured word.
 *
 * `flush` drops the button's own margins for use inside stack(), which owns the
 * vertical rhythm itself — a margin here on top of a stack gap is exactly the
 * kind of double spacing that makes one gap in an email look wrong next to the
 * others. Default is the old margin, so the templates that don't stack are
 * untouched.
 */
function button(href, label, { flush = false } = {}) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:${flush ? '0' : '6px 0 18px 0'};">
  <tr><td align="center" bgcolor="${BRAND}" style="border-radius:8px;">
    <a href="${esc(href)}" style="display:inline-block;padding:13px 26px;font-family:Helvetica,Arial,sans-serif;font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:8px;">${esc(label)}</a>
  </td></tr>
</table>`;
}

/** A boxed monospace code, sized to be read off a phone at a counter. */
function codeBlock(code) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:6px 0 18px 0;">
  <tr><td align="center" bgcolor="${PAGE}" style="border:2px solid ${ACCENT};border-radius:10px;padding:18px;">
    <span style="font-family:'Courier New',Courier,monospace;font-size:30px;font-weight:bold;letter-spacing:5px;color:${BRAND};">${esc(code)}</span>
  </td></tr>
</table>`;
}

/* ---------- even vertical rhythm ---------- */
//
// The problem these solve: every block in this file used to carry its own
// bottom margin (p 14px, button 6/18px, codeBlock 6/18px), so the gap between
// any two blocks was whatever their two margins happened to add up to — 14px
// between paragraphs, 20px above a button, 18px below it. Nobody can name the
// rule because there isn't one, and on a long email the unevenness reads as
// sloppiness even to someone who could not say why.
//
// So: blocks below carry NO margin of their own, and stack() owns every gap.
// Two values, used everywhere — GAP_TIGHT inside a section, GAP_SECTION between
// sections. Change one constant, the whole email re-spaces evenly.

const GAP_SECTION = 26;   // between the titled sections of a card
const GAP_TIGHT = 12;     // between lines and list rows inside one section

/**
 * Stack blocks with ONE gap between them and none after the last.
 *
 * A single table with one row per block, not nested tables: Outlook renders
 * this as plain table cells with padding, which is the one box model every
 * client agrees on. The "none after the last" half is what keeps a section's
 * own trailing space from adding to the gap that follows it.
 */
function stack(blocks, gap = GAP_SECTION) {
  const rows = blocks.filter(Boolean);
  if (!rows.length) return '';
  const cells = rows.map((html, i) =>
    `<tr><td style="padding:0 0 ${i === rows.length - 1 ? 0 : gap}px 0;">${html}</td></tr>`
  ).join('\n');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${cells}
</table>`;
}

/** A line of body copy carrying no margin. Spacing comes from stack(). */
function line(html, extra = '') {
  return `<p style="margin:0;font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:${INK};${extra}">${html}</p>`;
}

/** A section heading inside the card. Sized between the h1 and body copy. */
function h2(text) {
  return `<p style="margin:0;font-family:Helvetica,Arial,sans-serif;font-size:17px;font-weight:bold;line-height:1.35;color:${INK};">${esc(text)}</p>`;
}

/**
 * A numbered list, as a two-column table rather than an <ol>.
 *
 * Outlook and Gmail both mangle list indentation (Outlook applies Word's list
 * margins, Gmail rewrites the padding), and a step list whose numbers do not
 * line up with their text is exactly the kind of small wrongness that makes a
 * nervous reader stop following instructions. A table cannot drift.
 *
 * Numbers are real content here, not decoration: these steps must be done in
 * order, and someone reading them off a screen at a counter needs to be able to
 * say "I'm on four".
 */
function steps(items) {
  const rows = items.filter(Boolean).map((html, i, all) => {
    const pad = i === all.length - 1 ? 0 : GAP_TIGHT;
    return `
  <tr>
    <td valign="top" style="padding:0 10px ${pad}px 0;font-family:Helvetica,Arial,sans-serif;font-size:15px;font-weight:bold;line-height:1.6;color:${BRAND};">${i + 1}.</td>
    <td valign="top" style="padding:0 0 ${pad}px 0;font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:${INK};">${html}</td>
  </tr>`;
  }).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}</table>`;
}

/** An unordered list, same table reasoning as steps(). Order carries nothing. */
function bullets(items) {
  const rows = items.filter(Boolean).map((html, i, all) => {
    const pad = i === all.length - 1 ? 0 : GAP_TIGHT;
    return `
  <tr>
    <td valign="top" style="padding:0 10px ${pad}px 0;font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:${BRAND};">&bull;</td>
    <td valign="top" style="padding:0 0 ${pad}px 0;font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:${INK};">${html}</td>
  </tr>`;
  }).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}</table>`;
}

/** A tinted aside for a caveat that must not read as part of the main flow. */
function note(html) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
  <tr><td bgcolor="${PAGE}" style="border:1px solid ${EDGE};border-radius:8px;padding:14px 16px;font-family:Helvetica,Arial,sans-serif;font-size:14px;line-height:1.6;color:${MUTED};">${html}</td></tr>
</table>`;
}

/** Standard small print. `extra` is appended as its own line when given. */
function footerLines(extra = '') {
  const base = `WeRewards &middot; points at the spots around campus`;
  return extra ? `${extra}<br />${base}` : base;
}

/* ==================== vendor lifecycle ==================== */

/**
 * Sent the instant a /join application lands, before any human has looked at it.
 *
 * Its only job is to close the loop: someone just typed their business, their
 * phone number and a password they chose into a form on the internet and got a
 * 201 back. Without this, the next thing they hear from us is either nothing or
 * an acceptance days later, and in between the reasonable assumption is that it
 * did not go through. It therefore states plainly what happens next and does
 * NOT promise a decision date we cannot keep.
 */
export function applicationReceived({ businessName, contactName, locationCount = 1 } = {}) {
  const name = esc(contactName || 'there');
  const biz = esc(businessName || 'your business');
  const many = locationCount > 1;

  const body = [
    p(`Hi ${name},`),
    p(`We’ve got your application for <strong>${biz}</strong>${many ? ` and its ${locationCount} locations` : ''}. It’s in the queue.`),
    p(`Someone on the WeRewards team reads every application by hand. We’ll email you either way once we’ve looked at yours. If we need anything else first, we’ll call the number you gave us.`),
    p(`Nothing to do in the meantime. You picked your password when you applied, and it’s the one you’ll sign in with the moment you’re approved.`, `color:${MUTED};font-size:14px;`),
  ].join('\n');

  const text = [
    `Hi ${contactName || 'there'},`,
    '',
    `We've got your application for ${businessName || 'your business'}${many ? ` and its ${locationCount} locations` : ''}. It's in the queue.`,
    '',
    `Someone on the WeRewards team reads every application by hand. We'll email you either way once we've looked at yours. If we need anything else first, we'll call the number you gave us.`,
    '',
    `Nothing to do in the meantime. You picked your password when you applied, and it's the one you'll sign in with the moment you're approved.`,
    '',
    'WeRewards',
  ].join('\n');

  return {
    subject: `We got your WeRewards application`,
    html: layout({
      title: 'Application received',
      preheader: `${businessName || 'Your application'} is in the queue. We’ll email you either way.`,
      body,
      footer: footerLines('You’re getting this because you applied at WeRewards.'),
    }),
    text,
  };
}

/**
 * Sent on accept, from /admin. This is the email that has to actually get
 * someone signed in, so the sign-in address is stated explicitly rather than
 * left as "the email you applied with" — a chain owner may have applied with
 * one address and read mail at another.
 *
 * `linkedExisting` is the case where the address already had a WeRewards
 * account (migration-035 links it instead of creating one). Saying "use the
 * password you already have" is the entire difference between that vendor
 * signing in and that vendor phoning for a reset code on day one, because the
 * password they chose on the application form is NOT the one that works.
 */
export function applicationAccepted({
  businessName, contactName, email, linkedExisting = false, locationCount = 1, terminalUrl = '/terminal/',
} = {}) {
  const name = esc(contactName || 'there');
  const biz = esc(businessName || 'your business');
  const many = locationCount > 1;

  // What we ask them to TYPE, not what the button links to. 'https://' and a
  // trailing slash are both noise to someone copying an address off a screen
  // onto a Post-it, and the trailing slash in particular gets read as a full
  // stop and dropped, which teaches them the address we gave them is wrong.
  const typeAddress = esc(String(terminalUrl).replace(/^https?:\/\//, '').replace(/\/+$/, ''));

  const passwordLine = linkedExisting
    ? `This email already had a WeRewards account, so we linked it rather than making a second one. <strong>Sign in with the password you already use</strong>, not the one you typed on the application form.`
    : `Sign in with the password you chose when you applied.`;

  const body = stack([

    stack([
      line(`Hi ${name},`),
      line(`<strong>${biz}</strong> is approved and live on WeRewards.${many ? ` All ${locationCount} locations are set up, and you switch between them from the name at the top of the terminal.` : ''}`),
    ], GAP_TIGHT),

    stack([
      h2('Signing in'),
      line(`Sign in as <strong>${esc(email || '')}</strong>. ${passwordLine}`),
      button(terminalUrl, 'Open your terminal', { flush: true }),
    ], GAP_TIGHT),

    // The install steps. Written for someone who has never been told what a
    // browser is, so every step names a thing they can SEE on the screen rather
    // than a thing they would have to already know the word for. Deliberately
    // free of version numbers: an iPad owner cannot reliably say whether they
    // are on iPadOS 17 or 26, and a step that starts by asking them to find out
    // is a step they stop at. Where the interface genuinely differs, the step
    // names both possibilities and tells them to tap whichever one is there.
    stack([
      h2('Putting the terminal on your iPad'),
      line(`This gives you a proper app icon on the iPad home screen, so nobody has to type an address at the start of a shift.`),
      // Ahead of the steps, not after them: it is a precondition, and a vendor
      // who reads it only at the end has already installed an icon whose
      // scanner cannot work and now has to be told to delete it again.
      note(`<strong>If this iPad is an older one, check this before you start.</strong> Open Settings, then General, then About, and find Software Version. If it is 14.3 or higher, carry on. If it is lower, do not add the icon: on those iPads the barcode scanner cannot use the camera from a home screen icon. Open <strong>${typeAddress}</strong> in Safari instead, and everything works normally.`),
      steps([
        `On the iPad, open <strong>Safari</strong>. It is the blue compass icon on the home screen. Chrome will not do this, and neither will a page that opened by itself from another app.`,
        `Type <strong>${typeAddress}</strong> into the long box across the top, then tap Go. Do not sign in yet.`,
        `At the <strong>right-hand end</strong> of that same box, tap the small <strong>square with an arrow pointing up out of it</strong>. If you cannot see one, tap the <strong>three dots</strong> at that end instead, then tap <strong>Share</strong>.`,
        `A menu drops down. Slide it upwards to scroll, because it is longer than it looks, and tap <strong>Add to Home Screen</strong>. Do not tap Add Bookmark, which sounds right and does nothing useful here.`,
        `Type a short name, your shop name is ideal, then tap <strong>Add</strong> in the <strong>top-right corner</strong> of the little box.`,
        `Go back to the home screen and tap your new icon. If the page fills the whole screen and there is no address box along the top, it worked. Sign in there and it will remember you.`,
      ]),
    ], GAP_TIGHT),

    stack([
      h2('First things worth doing'),
      bullets([
        `Set a staff PIN. It is what stops a customer redeeming a reward themselves.`,
        `Check your items have the point prices you want. Customers earn 1 point per $1 at every spot.`,
        `Print your QR poster from the terminal and put it by the till.`,
      ]),
    ], GAP_TIGHT),

    line(`If anything looks wrong, reply to this email or write to us at <strong>contactwerewards@gmail.com</strong> and a person will get back to you.`, `color:${MUTED};font-size:14px;`),

  ]);

  const text = [
    `Hi ${contactName || 'there'},`,
    '',
    `${businessName || 'Your business'} is approved and live on WeRewards.${many ? ` All ${locationCount} locations are set up, and you switch between them from the name at the top of the terminal.` : ''}`,
    '',
    'SIGNING IN',
    '',
    `Sign in as ${email || ''}. ${linkedExisting
      ? 'This email already had a WeRewards account, so we linked it rather than making a second one. Sign in with the password you already use, not the one you typed on the application form.'
      : 'Sign in with the password you chose when you applied.'}`,
    '',
    `Open your terminal: ${terminalUrl}`,
    '',
    'PUTTING THE TERMINAL ON YOUR IPAD',
    '',
    'This gives you a proper app icon on the iPad home screen, so nobody has to type an address at the start of a shift.',
    '',
    `If this iPad is an older one, check this before you start. Open Settings, then General, then About, and find Software Version. If it is 14.3 or higher, carry on. If it is lower, do not add the icon: on those iPads the barcode scanner cannot use the camera from a home screen icon. Open ${typeAddress.replace(/&amp;/g, '&')} in Safari instead, and everything works normally.`,
    '',
    '1. On the iPad, open Safari. It is the blue compass icon on the home screen. Chrome will not do this, and neither will a page that opened by itself from another app.',
    `2. Type ${typeAddress.replace(/&amp;/g, '&')} into the long box across the top, then tap Go. Do not sign in yet.`,
    '3. At the right-hand end of that same box, tap the small square with an arrow pointing up out of it. If you cannot see one, tap the three dots at that end instead, then tap Share.',
    '4. A menu drops down. Slide it upwards to scroll, because it is longer than it looks, and tap "Add to Home Screen". Do not tap "Add Bookmark", which sounds right and does nothing useful here.',
    '5. Type a short name, your shop name is ideal, then tap Add in the top-right corner of the little box.',
    '6. Go back to the home screen and tap your new icon. If the page fills the whole screen and there is no address box along the top, it worked. Sign in there and it will remember you.',
    '',
    'FIRST THINGS WORTH DOING',
    '',
    '- Set a staff PIN. It is what stops a customer redeeming a reward themselves.',
    '- Check your items have the point prices you want. Customers earn 1 point per $1 at every spot.',
    '- Print your QR poster from the terminal and put it by the till.',
    '',
    'If anything looks wrong, reply to this email or write to us at contactwerewards@gmail.com and a person will get back to you.',
    '',
    'WeRewards',
  ].join('\n');

  return {
    subject: `${businessName || 'Your business'} is live on WeRewards`,
    html: layout({
      title: 'You’re approved',
      preheader: `Sign in at ${email || 'your email'}, then put the terminal on your iPad.`,
      body,
      footer: footerLines(),
    }),
    text,
  };
}

/**
 * The password reset code.
 *
 * Read the constraints off src/lib/reset-codes.js: the code is grouped
 * XXXX-XXXX because it was designed to be dictated down a phone, and the
 * alphabet already drops every glyph that looks like another. Rendering it big,
 * monospaced and letter-spaced is the same idea for a screen: someone is
 * copying this into a terminal on a counter, often from a phone, in a hurry.
 *
 * It is NOT a magic link. A click-to-reset URL in email would move the entire
 * security boundary into the mailbox, and the flow this stack has (type the
 * code, choose the password, five guesses, thirty minutes) already works from
 * a device that is not the one holding the mail.
 */
export function vendorResetCode({ businessName, code, ttlMinutes = 30, terminalUrl = '/terminal/', selfServe = false } = {}) {
  const biz = esc(businessName || 'your WeRewards account');

  const body = [
    p(selfServe
      ? `Someone asked to reset the password for <strong>${biz}</strong>. Here’s the code.`
      : `Here’s the one-time code to reset the password for <strong>${biz}</strong>.`),
    codeBlock(code),
    p(`Open the terminal, tap <strong>Forgot password?</strong>, and type this code with your new password.`),
    button(terminalUrl, 'Open the terminal'),
    p(`The code works once and expires in ${ttlMinutes} minutes. Five wrong tries and it stops working.`, `color:${MUTED};font-size:14px;`),
    p(selfServe
      ? `If this wasn’t you, you can ignore this email. Your password hasn’t changed, and nobody can use this code without reading it here.`
      : `If you didn’t ask for this, ignore it. Your password hasn’t changed.`, `color:${MUTED};font-size:14px;`),
  ].join('\n');

  const text = [
    selfServe
      ? `Someone asked to reset the password for ${businessName || 'your WeRewards account'}.`
      : `Here's the one-time code to reset the password for ${businessName || 'your WeRewards account'}.`,
    '',
    `    ${code}`,
    '',
    `Open the terminal (${terminalUrl}), tap "Forgot password?", and type this code with your new password.`,
    '',
    `The code works once and expires in ${ttlMinutes} minutes. Five wrong tries and it stops working.`,
    '',
    `If you didn't ask for this, ignore it. Your password hasn't changed.`,
    '',
    'WeRewards',
  ].join('\n');

  return {
    subject: `Your WeRewards reset code: ${code}`,
    html: layout({
      title: 'Password reset code',
      // The code goes in the subject AND the preheader on purpose: a vendor at a
      // counter can then read it straight off the notification without opening
      // anything. It is single-use and short-lived, which is what makes that an
      // acceptable trade rather than a leak.
      preheader: `${code} — expires in ${ttlMinutes} minutes.`,
      body,
      footer: footerLines('Sent because a password reset was requested for this login.'),
    }),
    text,
  };
}

/**
 * "3 days", "a week", "24 hours": how long a deal runs, as the terminal's own
 * chips name it. Hours that are not whole days stay hours.
 */
function runLength(hours) {
  const h = Number(hours) || 0;
  if (h === 168) return 'a week';
  if (h > 0 && h % 24 === 0) return h === 24 ? '1 day' : `${h / 24} days`;
  return `${h} hours`;
}

/**
 * The answer to a vendor's request to send one deal to every student
 * (migration-069), approved or denied from /admin.
 *
 * One template with two outcomes, because the vendor asked one question and
 * the answer should look the same either way. The deal's own words are quoted
 * back: a vendor can have several requests in their history, and "your request"
 * alone does not say which one this is.
 *
 * The operator's note is printed verbatim when there is one. On a denial it is
 * the reason, which is the whole point of denying with a note; with no note the
 * email says so and gives the support address instead, because replies to the
 * From address are not read.
 *
 * Transactional, not marketing: it answers something the vendor asked for.
 */
export function dealRequestDecision({
  businessName, approved = false, title = '', body: dealBody = '', note: adminNote = '',
  durationHours = 72, terminalUrl = '/terminal/', quietStart = 22, quietEnd = 9,
} = {}) {
  const biz = esc(businessName || 'your spot');
  const lasts = runLength(durationHours);
  // An approval made at 11pm does not go out "in the next few minutes": quiet
  // hours hold every deal until morning, so the email says when, not just soon.
  const hour = (h) => `${h % 12 === 0 ? 12 : h % 12}${h < 12 || h === 24 ? 'am' : 'pm'}`;
  const quiet = quietStart === quietEnd ? '' : `, though never between ${hour(quietStart)} and ${hour(quietEnd)}`;
  const quote = `<strong>${esc(title)}</strong><br />${esc(dealBody)}`;
  const reason = String(adminNote ?? '').trim();
  const support = 'contactwerewards@gmail.com';

  const html = approved
    ? stack([
      line(`We approved the request from <strong>${biz}</strong> to send this deal to every student on WeRewards:`),
      note(quote),
      line(`It starts going out within a few minutes${quiet}, and runs for ${lasts}. It shows in every student’s Deals list straight away. Students who have already had their notifications for the day get it later, so it can take a day to reach everyone. It doesn’t use one of your weekly sends.`),
      line(`Please honor the offer for as long as it runs. You can take it down at any time from the Deals tab in the terminal.`),
      reason ? line(`A note from the WeRewards team: “${esc(reason)}”`) : '',
      button(terminalUrl, 'Open the terminal', { flush: true }),
    ])
    : stack([
      line(`We looked at the request from <strong>${biz}</strong> to send this deal to every student on WeRewards, and we aren’t sending it this time:`),
      note(quote),
      reason
        ? line(`<strong>Why:</strong> ${esc(reason)}`)
        : line(`We didn’t add a reason. If you’d like to know more, email us at ${esc(support)}.`),
      line(`Nothing was sent to students. You can still send deals to your own customers from the Deals tab as usual, or change the wording and ask again.`),
      button(terminalUrl, 'Open the terminal', { flush: true }),
    ]);

  const text = (approved
    ? [
      `We approved the request from ${businessName || 'your spot'} to send this deal to every student on WeRewards:`,
      '',
      `    ${title}`,
      `    ${dealBody}`,
      '',
      `It starts going out within a few minutes${quiet}, and runs for ${lasts}. It shows in every student's Deals list straight away. Students who have already had their notifications for the day get it later, so it can take a day to reach everyone. It doesn't use one of your weekly sends.`,
      '',
      'Please honor the offer for as long as it runs. You can take it down at any time from the Deals tab in the terminal.',
      ...(reason ? ['', `A note from the WeRewards team: "${reason}"`] : []),
    ]
    : [
      `We looked at the request from ${businessName || 'your spot'} to send this deal to every student on WeRewards, and we aren't sending it this time:`,
      '',
      `    ${title}`,
      `    ${dealBody}`,
      '',
      reason ? `Why: ${reason}` : `We didn't add a reason. If you'd like to know more, email us at ${support}.`,
      '',
      'Nothing was sent to students. You can still send deals to your own customers from the Deals tab as usual, or change the wording and ask again.',
    ]).concat(['', `Open the terminal: ${terminalUrl}`, '', 'WeRewards']).join('\n');

  return {
    subject: approved
      ? 'Approved: your deal is going to every student'
      : 'Your all-student deal request wasn’t approved',
    html: layout({
      title: approved ? 'Your deal was approved' : 'Request not approved',
      preheader: approved
        ? `“${title}” is going out to every student.`
        : (reason ? `Why: ${reason}`.slice(0, 120) : `“${title}” won’t be sent to every student.`),
      body: html,
      footer: footerLines('You’re getting this because your spot asked WeRewards to send a deal to every student.'),
    }),
    text,
  };
}

/**
 * The code that proves a student holds a university address.
 *
 * Same shape as vendorResetCode above and for the same reason — a code typed
 * from one device into another beats a magic link, which would move the whole
 * security boundary into the mailbox. The differences are what the code is FOR:
 *
 *   • It is six digits, not the dictated XXXX-XXXX alphabet. Nobody reads this
 *     one down a phone; they read it off a screen and type it into the app,
 *     which is the same job the earn code already does with six digits.
 *   • It names the account it will be linked TO. This mail lands in an inbox
 *     that may never have heard of WeRewards, and "someone is attaching this
 *     address to casey.p@gmail.com" is the one sentence that lets the reader
 *     tell a thing they started from a thing they should refuse.
 *   • It says what happens next, including the part that cannot be undone.
 *     Where the address already has its own account, accepting this merges two
 *     accounts into one permanently, and the person deciding that deserves to
 *     read it here as well as in the app.
 */
export function studentEmailCode({ code, signedInAs, ttlMinutes = 15, willMerge = false } = {}) {
  const who = esc(signedInAs || 'your WeRewards account');

  const body = [
    p(`Someone asked to add <strong>this email address</strong> to the WeRewards account signed in as <strong>${who}</strong>.`),
    codeBlock(code),
    p(`Type this code in the app to finish linking.`),
    willMerge
      ? p(`<strong>This address already has its own WeRewards account.</strong> Linking it will move that account’s points, punch cards and history into ${who}, and close it. That can’t be undone.`, 'font-size:14px;')
      : p(`Linking lets your points, punch cards and visits all live in one account.`, `color:${MUTED};font-size:14px;`),
    p(`The code works once and expires in ${ttlMinutes} minutes. Five wrong tries and it stops working.`, `color:${MUTED};font-size:14px;`),
    p(`If this wasn’t you, ignore this email. Nothing is linked until the code is typed, and nobody can use it without reading it here.`, `color:${MUTED};font-size:14px;`),
  ].join('\n');

  const text = [
    `Someone asked to add this email address to the WeRewards account signed in as ${signedInAs || 'your WeRewards account'}.`,
    '',
    `    ${code}`,
    '',
    'Type this code in the app to finish linking.',
    '',
    willMerge
      ? `This address already has its own WeRewards account. Linking it will move that account's points, punch cards and history into ${signedInAs}, and close it. That can't be undone.`
      : 'Linking lets your points, punch cards and visits all live in one account.',
    '',
    `The code works once and expires in ${ttlMinutes} minutes. Five wrong tries and it stops working.`,
    '',
    "If this wasn't you, ignore this email. Nothing is linked until the code is typed.",
    '',
    'WeRewards',
  ].join('\n');

  return {
    subject: `Your WeRewards link code: ${code}`,
    html: layout({
      title: 'Link your student email',
      preheader: `${code} — expires in ${ttlMinutes} minutes.`,
      body,
      footer: footerLines('Sent because someone asked to link this address to a WeRewards account.'),
    }),
    text,
  };
}

/* ==================== student deals ==================== */

/** English list, no em dashes. Same helper as src/lib/campaigns.js, same rules. */
function nameList(names) {
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The deal email. This is the ONLY marketing message in the system, and it is
 * sent only where a push notification could not be (see src/lib/campaigns.js),
 * so it carries the same bundle a notification would have carried.
 *
 * One card per vendor rather than a single blob, because the bundle is the
 * point: a student who hears from us once a day should see all four spots that
 * had something on, not the first one with "and 3 more" swallowing the rest.
 *
 * @param {Array<{campaignId, vendor, title, body}>} items
 */
export function dealDigest({ name, items = [], appUrl = '/', unsubscribeUrl = '' } = {}) {
  const list = items.filter(Boolean);
  if (!list.length) return null;

  const vendors = list.map((c) => c.vendor);
  const one = list.length === 1;

  const cards = list.map((c) => `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 12px 0;">
    <tr><td style="border:1px solid ${EDGE};border-left:4px solid ${ACCENT};border-radius:8px;padding:16px;">
      <div style="font-family:Helvetica,Arial,sans-serif;font-size:12px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${MUTED};margin:0 0 6px 0;">${esc(c.vendor)}</div>
      <div style="font-family:Helvetica,Arial,sans-serif;font-size:17px;font-weight:bold;color:${INK};margin:0 0 6px 0;">${esc(c.title)}</div>
      <div style="font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:${INK};">${esc(c.body)}</div>
    </td></tr>
  </table>`).join('\n');

  const greeting = name ? `Hi ${esc(String(name).split(' ')[0])},` : 'Hi,';

  const body = [
    p(greeting),
    p(one
      ? `<strong>${esc(vendors[0])}</strong> has something on.`
      : `${esc(nameList(vendors.slice(0, 4)))} have something on.`),
    cards,
    button(appUrl, one ? 'See the deal' : 'See what’s on'),
  ].join('\n');

  const text = [
    name ? `Hi ${String(name).split(' ')[0]},` : 'Hi,',
    '',
    one ? `${vendors[0]} has something on.` : `${nameList(vendors.slice(0, 4))} have something on.`,
    '',
    ...list.map((c) => `${c.vendor}\n${c.title}\n${c.body}\n`),
    `See it in the app: ${appUrl}`,
    '',
    unsubscribeUrl ? `Stop deal emails: ${unsubscribeUrl}` : '',
    'WeRewards',
  ].filter((l) => l !== '').join('\n');

  const footer = unsubscribeUrl
    ? `You’re getting this because deal emails are on for your WeRewards account, and we couldn’t reach this device with a notification.<br /><a href="${esc(unsubscribeUrl)}" style="color:${MUTED};">Turn deal emails off</a><br />${footerLines()}`
    : footerLines();

  return {
    subject: one ? `${vendors[0]}: ${list[0].title}` : `${list.length} spots have something on`,
    html: layout({
      // Raw, not escaped: layout() escapes the title itself, and an
      // already-escaped string here renders '&amp;' to the reader.
      title: one ? list[0].title : 'What’s on today',
      preheader: one ? `${vendors[0]}: ${list[0].body}` : `${nameList(vendors.slice(0, 3))}. Tap to see what’s on.`,
      body,
      footer,
    }),
    text,
  };
}

/* ==================== re-engagement ==================== */

/**
 * The kinds of reminder that may be sent by email, and the whole of that rule.
 *
 * ALL FIVE of composeReminder's tiers, since 2026-10-26. migration-064 emailed
 * only the three that name a fact true of this student in particular (a balance,
 * a shortfall, a live deal) and refused `discover` and `generic` as adverts,
 * on the ground that an email that says nothing costs the sending domain its
 * reputation. In practice that meant a student with no device and no points --
 * which is most of them -- was claimed, refused ('tier_not_emailable') and
 * deferred on every cadence, and never heard from at all. The owner chose reach
 * over that caution: every student the claim can reach by email now gets the
 * reminder their tier composes.
 *
 * What still holds them back is everything else: the Email alerts switch, the
 * unsubscribe link and suppression list, and the shared frequency budget the
 * claim spends. Privacy Policy §7.4 already covers this ("we choose what to
 * send, when, and by which of these two channels"), so no TERMS_VERSION bump.
 *
 * The risk that was traded, so it is not rediscovered as a surprise: the two
 * new tiers are the least specific mail we send, on the same domain every
 * password reset goes out on. Watch spam complaints in Resend after shipping.
 */
const EMAILABLE_REMINDER_KINDS = Object.freeze(['afford', 'close', 'deal', 'discover', 'generic']);

/** Is this reminder tier one we are willing to put in a mailbox? */
export const isEmailableReminder = (kind) => EMAILABLE_REMINDER_KINDS.includes(kind);

/**
 * A reminder about the student's own points, for a student push cannot reach.
 *
 * Takes the CANDIDATE rather than composeReminder's output, and that is
 * deliberate: the two channels share their facts and not their words. A push
 * body is 140 characters read off a lock screen, where "Free food is waiting!"
 * is warm; the same line as a subject is a spam filter's favourite shape, and
 * reaching the inbox is the entire point of this template existing. So the voice
 * here is calmer and more concrete, and the numbers come from one place.
 *
 * Returns null for a tier that may not be emailed (see isEmailableReminder) and
 * for a candidate missing the facts its own tier promises — a null is the
 * caller's signal to defer rather than send, exactly as dealDigest returns null
 * for an empty list.
 *
 * @param {object} c
 * @param {string} [c.name]          student's name, for the greeting
 * @param {string} c.kind            'afford' | 'close' | 'deal' | 'discover' | 'generic'
 * @param {string} [c.vendorName]
 * @param {string} [c.rewardTitle]
 * @param {number} [c.points]        balance at that vendor (afford)
 * @param {number} [c.shortfall]     points still needed (close)
 * @param {string} [c.dealTitle]     (deal)
 * @param {string} [c.appUrl]
 * @param {string} [c.unsubscribeUrl]
 */
export function pointsReminder({
  name,
  kind,
  vendorName,
  rewardTitle,
  points,
  shortfall,
  dealTitle,
  appUrl = '/',
  unsubscribeUrl = '',
} = {}) {
  if (!isEmailableReminder(kind)) return null;

  const vendor = String(vendorName ?? '').trim();
  const reward = String(rewardTitle ?? '').trim();
  const deal = String(dealTitle ?? '').trim();

  // Every tier but generic needs a vendor to name, and each needs its own facts.
  // A missing one means the cascade handed us something it should not have, and
  // guessing would put a sentence in front of a student that is not true of
  // them: the same reasoning reminders.js uses when it refuses to assert a
  // balance it could not read.
  if (!vendor && kind !== 'generic') return null;
  let subject;
  let lead;
  let detail;
  let heading;
  let cta = 'See your points';
  if (kind === 'generic') {
    // The tier that knows nothing specific about this student, so it says only
    // what is true of everyone: how the app works. No balance, no "your points
    // are waiting" (they may have none), and no free-food promise, because a
    // reward is whatever a vendor typed and plenty of them are discounts.
    subject = 'How your WeRewards points work';
    lead = 'Every visit to a spot on WeRewards earns you points there, and enough points get you one of that spot’s rewards.';
    detail = 'Open the app to see where you stand and what is on today.';
    heading = 'Your WeRewards';
    cta = 'Open WeRewards';
  } else if (kind === 'discover') {
    // "Not earned at", not the push's "not been to": the cascade knows where
    // they have scanned, not where they have walked in.
    subject = `${vendor} is on WeRewards`;
    lead = `You have not earned points at <strong>${esc(vendor)}</strong> yet. Every visit there earns you points toward its rewards.`;
    detail = 'Show your code at the counter next time you are there.';
    heading = `Try ${vendor}`;
    cta = 'See the spot';
  } else if (kind === 'afford') {
    if (!Number.isFinite(Number(points)) || !reward) return null;
    subject = `${vendor}: ${Number(points)} pts to spend`;
    lead = `You have <strong>${Number(points)} pts</strong> at ${esc(vendor)}, which is enough for ${esc(reward)}.`;
    detail = 'It is sitting there whenever you want it.';
    heading = `Your points at ${vendor}`;
  } else if (kind === 'close') {
    if (!Number.isFinite(Number(shortfall)) || !reward) return null;
    subject = `${vendor}: ${Number(shortfall)} pts to go`;
    lead = `You are <strong>${Number(shortfall)} pts</strong> from ${esc(reward)} at ${esc(vendor)}.`;
    detail = 'One more visit should just about do it.';
    heading = `Your points at ${vendor}`;
  } else {
    if (!deal) return null;
    subject = `${vendor}: ${deal}`;
    lead = `${esc(vendor)} has something on: <strong>${esc(deal)}</strong>.`;
    detail = 'Worth a look while it lasts.';
    heading = deal;
    cta = 'See the deal';
  }

  const greeting = name ? `Hi ${esc(String(name).split(' ')[0])},` : 'Hi,';

  const card = `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 12px 0;">
    <tr><td style="border:1px solid ${EDGE};border-left:4px solid ${ACCENT};border-radius:8px;padding:16px;">
      <div style="font-family:Helvetica,Arial,sans-serif;font-size:12px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${MUTED};margin:0 0 6px 0;">${esc(vendor || 'WeRewards')}</div>
      <div style="font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:${INK};">${lead}</div>
    </td></tr>
  </table>`;

  const body = [
    p(greeting),
    card,
    p(detail),
    button(appUrl, cta),
  ].join('\n');

  const text = [
    name ? `Hi ${String(name).split(' ')[0]},` : 'Hi,',
    '',
    // The same facts without the markup. strip the <strong> rather than keeping
    // a second copy of each sentence, so the two can never drift apart.
    lead.replace(/<[^>]+>/g, ''),
    detail,
    '',
    `Open WeRewards: ${appUrl}`,
    '',
    unsubscribeUrl ? `Stop these emails: ${unsubscribeUrl}` : '',
    'WeRewards',
  ].filter((l) => l !== '').join('\n');

  const footer = unsubscribeUrl
    ? `You’re getting this because email alerts are on for your WeRewards account, and we couldn’t reach you with a notification.<br /><a href="${esc(unsubscribeUrl)}" style="color:${MUTED};">Turn these emails off</a><br />${footerLines()}`
    : footerLines();

  return {
    subject,
    html: layout({
      // Raw, not escaped: layout() escapes the title itself.
      title: heading,
      preheader: `${lead.replace(/<[^>]+>/g, '')} ${detail}`,
      body,
      footer,
    }),
    text,
  };
}

/**
 * An operator announcement, for a student push cannot reach.
 *
 * The copy is whatever the operator typed, so this template adds no voice of its
 * own beyond the frame — and escapes all of it, because an announcement is
 * composed in a textarea on /admin and goes to every account on campus.
 *
 * Returns null without a body, which is the signal to settle the recipient
 * rather than send: an announcement with nothing in it is not worth a slot from
 * a student's two-per-day.
 */
export function announcement({ name, title, body: message, url, appUrl = '/', unsubscribeUrl = '' } = {}) {
  const heading = String(title ?? '').trim();
  const text_ = String(message ?? '').trim();
  if (!text_) return null;

  const greeting = name ? `Hi ${esc(String(name).split(' ')[0])},` : 'Hi,';
  // The operator's own link when they set one, the app otherwise. url is
  // validated at creation time (migration-061's create_admin_broadcast), so this
  // is a choice between two trusted values rather than a sanitiser.
  const href = String(url ?? '').trim() || appUrl;

  const bodyHtml = [
    p(greeting),
    p(`<strong>${esc(heading || 'An update from WeRewards')}</strong>`),
    p(esc(text_)),
    button(href, 'Open WeRewards'),
  ].join('\n');

  const textBody = [
    name ? `Hi ${String(name).split(' ')[0]},` : 'Hi,',
    '',
    heading || 'An update from WeRewards',
    text_,
    '',
    `Open WeRewards: ${href}`,
    '',
    unsubscribeUrl ? `Stop these emails: ${unsubscribeUrl}` : '',
    'WeRewards',
  ].filter((l) => l !== '').join('\n');

  const footer = unsubscribeUrl
    ? `You’re getting this because email alerts are on for your WeRewards account, and we couldn’t reach you with a notification.<br /><a href="${esc(unsubscribeUrl)}" style="color:${MUTED};">Turn these emails off</a><br />${footerLines()}`
    : footerLines();

  return {
    // The operator's title is the subject when they gave one. Clipped, because
    // an admin textarea has no length limit and a 200-character subject is
    // truncated by every inbox in a different place.
    subject: (heading || 'An update from WeRewards').slice(0, 80),
    html: layout({
      title: heading || 'An update from WeRewards',
      preheader: text_.slice(0, 140),
      body: bodyHtml,
      footer,
    }),
    text: textBody,
  };
}
