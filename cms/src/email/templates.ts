/**
 * Email content. Pure functions: an order in, a subject and two bodies out.
 *
 * ── WHAT THESE EMAILS SAY, AND DO NOT SAY ───────────────────────────────────
 *
 * Only facts the order record holds: what was ordered, what was charged, which
 * carrier, which tracking number. No delivery date is promised, no customs
 * outcome is predicted, and no legal entity or address is named — those belong
 * to the merchant's reviewed policies, which the emails link to rather than
 * paraphrase.
 *
 * Every value that came from a customer or an operator is HTML-escaped. The
 * plain-text part is a real alternative, not an afterthought: it is what a
 * spam filter and a screen reader read first.
 *
 * The brand is a parameter. Nothing here knows the store's name.
 */

export type Brand = { name: string; storefrontOrigin?: string; supportEmail?: string };

export type OrderForEmail = {
  reference: string;
  isTest?: boolean;
  currency: string;
  items?: { productName: string; variantLabel?: string | null; sku: string; quantity: number; unitPrice: unknown; lineTotal: unknown }[];
  subtotal?: unknown;
  shippingTotal?: unknown;
  total?: unknown;
  refundedTotal?: unknown;
  shippingAddress?: { name?: string; line1?: string; line2?: string; city?: string; region?: string; postalCode?: string; country?: string } | null;
  shippingCarrier?: string | null;
  shippingService?: string | null;
  incoterm?: string | null;
  trackingNumber?: string | null;
  trackingUrl?: string | null;
};

export type Rendered = { subject: string; text: string; html: string };

export const escapeHtml = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** A header value must be one line; a subject with a newline is an injection. */
const oneLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim().slice(0, 200);

const money = (value: unknown, currency: string) => {
  const amount = Number(value);
  return `${currency} ${Number.isFinite(amount) ? amount.toFixed(2) : '0.00'}`;
};

const CARRIER: Record<string, string> = { thailand_post: 'Thailand Post', dhl: 'DHL', fedex: 'FedEx', manual: 'Courier' };

function httpsUrl(value: unknown): string | undefined {
  return typeof value === 'string' && /^https:\/\/[^\s<>"']+$/.test(value) ? value : undefined;
}

type Block = { heading?: string; lines: string[] };

function layout(brand: Brand, order: OrderForEmail, title: string, intro: string[], blocks: Block[], link?: { label: string; url: string }): Rendered {
  const test = order.isTest ? 'TEST ORDER — no payment was taken and nothing will be shipped.' : undefined;
  const footer = [
    brand.supportEmail ? `Questions? Reply to this email or write to ${brand.supportEmail}.` : 'Questions? Reply to this email.',
    brand.storefrontOrigin ? `${brand.name} — ${brand.storefrontOrigin}` : brand.name,
  ];

  const text = [
    test,
    title.toUpperCase(),
    '',
    ...intro,
    ...blocks.flatMap((block) => ['', ...(block.heading ? [block.heading.toUpperCase()] : []), ...block.lines]),
    ...(link ? ['', `${link.label}: ${link.url}`] : []),
    '',
    '--',
    ...footer,
  ]
    .filter((line) => line !== undefined)
    .join('\n');

  const p = (line: string) => `<p style="margin:0 0 8px">${escapeHtml(line)}</p>`;
  const html = [
    '<!doctype html><html><body style="margin:0;padding:24px;background:#f4f4f4;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#111">',
    '<div style="max-width:560px;margin:0 auto;background:#ffffff;padding:28px">',
    test ? `<p style="margin:0 0 16px;padding:10px 12px;background:#fff3cd;color:#5c4400;font-weight:bold">${escapeHtml(test)}</p>` : '',
    `<p style="margin:0 0 4px;font-size:12px;letter-spacing:2px;color:#555">${escapeHtml(brand.name.toUpperCase())}</p>`,
    `<h1 style="margin:0 0 16px;font-size:22px;line-height:1.2">${escapeHtml(title)}</h1>`,
    ...intro.map(p),
    ...blocks.map(
      (block) =>
        `<div style="margin:18px 0 0;padding:14px 0 0;border-top:1px solid #dddddd">${
          block.heading ? `<p style="margin:0 0 8px;font-size:12px;letter-spacing:1px;color:#555">${escapeHtml(block.heading.toUpperCase())}</p>` : ''
        }${block.lines.map(p).join('')}</div>`,
    ),
    link ? `<p style="margin:22px 0 0"><a href="${escapeHtml(link.url)}" style="display:inline-block;padding:11px 18px;background:#111111;color:#ffffff;text-decoration:none;font-weight:bold">${escapeHtml(link.label)}</a></p>` : '',
    `<p style="margin:24px 0 0;padding:14px 0 0;border-top:1px solid #dddddd;font-size:12px;color:#555">${footer.map(escapeHtml).join('<br>')}</p>`,
    '</div></body></html>',
  ].join('');

  return { subject: oneLine(`${order.isTest ? '[TEST] ' : ''}${title} — ${brand.name} ${order.reference}`), text, html };
}

function itemLines(order: OrderForEmail): string[] {
  return (order.items ?? []).map(
    (item) =>
      `${item.quantity} × ${item.productName}${item.variantLabel ? ` — ${item.variantLabel}` : ''} (SKU ${item.sku}) — ${money(item.lineTotal, order.currency)}`,
  );
}

function totals(order: OrderForEmail): string[] {
  return [
    `Subtotal: ${money(order.subtotal, order.currency)}`,
    `Shipping: ${money(order.shippingTotal, order.currency)}`,
    `Total: ${money(order.total, order.currency)}`,
  ];
}

function addressLines(order: OrderForEmail): string[] {
  const a = order.shippingAddress ?? {};
  return [a.name, a.line1, a.line2, [a.city, a.region, a.postalCode].filter(Boolean).join(', '), a.country].filter((line): line is string => Boolean(line));
}

function shippingMethod(order: OrderForEmail): string[] {
  const carrier = order.shippingCarrier ? (CARRIER[order.shippingCarrier] ?? order.shippingCarrier) : undefined;
  const lines = [[carrier, order.shippingService].filter(Boolean).join(' — ')].filter(Boolean);
  if (order.incoterm === 'DAP') lines.push('Shipped DAP: import duties, taxes and customs fees in your country are not included and are payable by you on delivery.');
  if (order.incoterm === 'DDP') lines.push('Shipped DDP: import duties and taxes are included in the shipping price.');
  return lines;
}

const orderLink = (url: string | undefined) => (url ? { label: 'View your order', url } : undefined);

/**
 * `paid: false` is the delayed-payment case (bank transfer and similar): the
 * order exists and stock is held, but nothing ships until the funds arrive.
 */
export function orderConfirmation(brand: Brand, order: OrderForEmail, options: { paid: boolean; orderUrl?: string }): Rendered {
  return layout(
    brand,
    order,
    options.paid ? 'Order confirmed' : 'Order received — awaiting payment',
    options.paid
      ? [`Thank you. We have received your payment for order ${order.reference} and will start preparing it.`]
      : [`Thank you. Order ${order.reference} has been placed. Your payment method takes time to clear; we will email you again when the funds arrive, and prepare the order then.`],
    [
      { heading: 'Items', lines: itemLines(order) },
      { heading: 'Totals', lines: totals(order) },
      { heading: 'Shipping to', lines: addressLines(order) },
      { heading: 'Shipping method', lines: shippingMethod(order) },
    ],
    orderLink(options.orderUrl),
  );
}

/** Sent when a delayed payment finally clears. */
export function paymentConfirmation(brand: Brand, order: OrderForEmail, options: { orderUrl?: string }): Rendered {
  return layout(
    brand,
    order,
    'Payment received',
    [`Your payment of ${money(order.total, order.currency)} for order ${order.reference} has cleared. We are now preparing it.`],
    [{ heading: 'Items', lines: itemLines(order) }],
    orderLink(options.orderUrl),
  );
}

export function shippingNotification(brand: Brand, order: OrderForEmail, options: { orderUrl?: string }): Rendered {
  const carrier = order.shippingCarrier ? (CARRIER[order.shippingCarrier] ?? order.shippingCarrier) : 'the carrier';
  const tracking = httpsUrl(order.trackingUrl);
  const lines = [
    `Carrier: ${carrier}${order.shippingService ? ` — ${order.shippingService}` : ''}`,
    order.trackingNumber ? `Tracking number: ${order.trackingNumber}` : 'This shipment has no tracking number.',
    ...(tracking ? [`Track it: ${tracking}`] : []),
  ];
  return layout(
    brand,
    order,
    'Your order has shipped',
    [`Order ${order.reference} has been handed to ${carrier}. Tracking can take a day or two to show movement.`],
    [
      { heading: 'Shipment', lines },
      { heading: 'Shipping to', lines: addressLines(order) },
      { heading: 'Customs', lines: shippingMethod(order).slice(1) },
      { heading: 'Items', lines: itemLines(order) },
    ].filter((block) => block.lines.length > 0),
    orderLink(options.orderUrl),
  );
}

export function refundConfirmation(brand: Brand, order: OrderForEmail, options: { amount: unknown; full: boolean; orderUrl?: string }): Rendered {
  return layout(
    brand,
    order,
    options.full ? 'Your order has been refunded' : 'A refund has been issued',
    [
      `We have refunded ${money(options.amount, order.currency)} on order ${order.reference} to your original payment method.`,
      'Banks usually show a refund within 5 to 10 business days.',
    ],
    [{ heading: 'Refund', lines: [`This refund: ${money(options.amount, order.currency)}`, `Refunded in total: ${money(order.refundedTotal, order.currency)} of ${money(order.total, order.currency)}`] }],
    orderLink(options.orderUrl),
  );
}

/**
 * Operational alerts go to staff, not customers, and deliberately carry NO
 * customer details: an order reference and what went wrong. The admin holds
 * the rest, behind a login.
 */
export function adminAlert(brand: Brand, alert: { kind: string; orderReference?: string; message: string; adminUrl?: string }): Rendered {
  const title = `Store alert: ${alert.kind.replace(/[._]/g, ' ')}`;
  const lines = [alert.orderReference ? `Order: ${alert.orderReference}` : undefined, alert.message].filter((line): line is string => Boolean(line));
  const text = [title.toUpperCase(), '', ...lines, ...(alert.adminUrl ? ['', `Open the admin: ${alert.adminUrl}`] : []), '', '--', `${brand.name} — automatic alert. Do not forward: act on it in the admin.`].join('\n');
  const html = `<!doctype html><html><body style="margin:0;padding:24px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#111"><h1 style="margin:0 0 12px;font-size:20px">${escapeHtml(title)}</h1>${lines
    .map((line) => `<p style="margin:0 0 8px">${escapeHtml(line)}</p>`)
    .join('')}${alert.adminUrl ? `<p style="margin:16px 0 0"><a href="${escapeHtml(alert.adminUrl)}">Open the admin</a></p>` : ''}<p style="margin:20px 0 0;font-size:12px;color:#555">${escapeHtml(brand.name)} — automatic alert.</p></body></html>`;
  return { subject: oneLine(`[${brand.name}] ${title}${alert.orderReference ? ` — ${alert.orderReference}` : ''}`), text, html };
}
