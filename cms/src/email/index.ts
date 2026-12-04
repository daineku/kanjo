import type { Core } from '@strapi/strapi';

import { runAsSystem } from '../commerce/actor';
import { loadSettings } from '../commerce/catalog';
import { env, publicOrigin, storeName, storefrontOrigin } from '../commerce/config';
import { orderLinkToken } from '../commerce/util';
import { emailConfigFromEnv, type EmailConfig } from './config';
import { createEmailProvider, type EmailProvider } from './providers';
import { adminAlert, orderConfirmation, paymentConfirmation, refundConfirmation, shippingNotification, type Brand, type OrderForEmail, type Rendered } from './templates';

/**
 * Transactional email.
 *
 * ── DISABLED UNTIL CONFIGURED ───────────────────────────────────────────────
 *
 * With no complete provider configuration (./config.ts) every function here
 * returns 'disabled' and does nothing at all: no row, no request, no queue to
 * flush later. Turning email on does not send a backlog.
 *
 * ── AN EMAIL CAN NEVER BREAK AN ORDER ───────────────────────────────────────
 *
 * Every entry point catches everything. A payment is confirmed, a refund is
 * recorded and an order ships whether or not the email about it could be
 * sent; the failure is in the Email log, and the retry job picks it up.
 *
 * ── EXACTLY ONE EMAIL PER EVENT ─────────────────────────────────────────────
 *
 * Webhooks are redelivered and admin forms are resubmitted, so each email has
 * a dedupe key (`order_confirmation:LF-…`, `refund:LF-…:<id>`) with a UNIQUE
 * constraint. The row is inserted BEFORE the provider is called; a second
 * attempt for the same key fails the insert and stops there.
 *
 * ── WHERE CUSTOMER EMAILS MAY GO ────────────────────────────────────────────
 *
 * Only to the address on a PAID (or payment-pending, processor-confirmed)
 * order. Starting a checkout sends nothing, so the form cannot be used to mail
 * arbitrary addresses.
 */

const LOG_UID = 'api::email-log.email-log';
const MAX_ATTEMPTS = 5;

export type EmailKind = 'order_confirmation' | 'payment_confirmation' | 'shipping_notification' | 'refund_confirmation' | 'admin_alert';
export type EmailOutcome = 'disabled' | 'sent' | 'failed' | 'duplicate' | 'skipped';

let cached: { key: string; config: EmailConfig; provider?: EmailProvider } | undefined;

function mailer(): { config: EmailConfig; provider?: EmailProvider } {
  const config = emailConfigFromEnv(env());
  const key = JSON.stringify(config);
  if (cached?.key !== key) cached = { key, config, provider: config.enabled ? createEmailProvider(config) : undefined };
  return cached;
}

export function emailEnabled(): boolean {
  return mailer().config.enabled;
}

async function brand(strapi: Core.Strapi): Promise<Brand> {
  let supportEmail: string | undefined;
  try {
    supportEmail = (await loadSettings(strapi)).supportEmail;
  } catch {
    supportEmail = undefined;
  }
  return { name: storeName(env()), storefrontOrigin: storefrontOrigin(env()), supportEmail };
}

/** A link that opens the order without asking for the email address again. */
function orderUrl(order: { reference: string; accessTokenHash?: string | null }): string | undefined {
  const origin = storefrontOrigin(env());
  if (!origin) return undefined;
  const token = orderLinkToken(order);
  return `${origin}/orders/${encodeURIComponent(order.reference)}${token ? `?t=${token}` : ''}`;
}

type Delivery = { dedupeKey: string; kind: EmailKind; audience: 'customer' | 'admin'; to: string; orderReference?: string; rendered: Rendered };

async function deliver(strapi: Core.Strapi, delivery: Delivery): Promise<EmailOutcome> {
  const { config, provider } = mailer();
  if (!config.enabled || !provider) return 'disabled';

  return runAsSystem('email', async () => {
    let row: any;
    try {
      row = await strapi.documents(LOG_UID as any).create({
        data: {
          dedupeKey: delivery.dedupeKey.slice(0, 250),
          kind: delivery.kind,
          audience: delivery.audience,
          orderReference: delivery.orderReference,
          subject: delivery.rendered.subject,
          status: 'sending',
          provider: provider.id,
          attempts: 0,
          payload: { to: delivery.to, ...delivery.rendered },
        } as any,
      });
    } catch {
      return 'duplicate';
    }
    return attempt(strapi, provider, row);
  });
}

async function attempt(strapi: Core.Strapi, provider: EmailProvider, row: any): Promise<EmailOutcome> {
  const payload = row.payload ?? {};
  const attempts = Number(row.attempts ?? 0) + 1;
  const result = await provider.send({
    to: payload.to,
    subject: payload.subject,
    text: payload.text,
    html: payload.html,
    idempotencyKey: row.dedupeKey,
  });
  if (result.ok) {
    await strapi.documents(LOG_UID as any).update({
      documentId: row.documentId,
      // The rendered body is dropped once delivered: it holds an address, and
      // the order already has it.
      data: { status: 'sent', attempts, providerMessageId: result.messageId, sentAt: new Date().toISOString(), error: null, payload: null } as any,
    });
    return 'sent';
  }
  const final = !result.retryable || attempts >= MAX_ATTEMPTS;
  await strapi.documents(LOG_UID as any).update({
    documentId: row.documentId,
    data: { status: final ? 'abandoned' : 'failed', attempts, error: result.error.slice(0, 2000), ...(final ? { payload: null } : {}) } as any,
  });
  strapi.log.warn(`[email] ${row.kind} ${row.orderReference ?? ''}: ${result.error}${final ? ' (giving up)' : ' (will retry)'}`);
  return 'failed';
}

/** Cron: second and later attempts for emails whose first attempt failed. */
export async function retryFailedEmails(strapi: Core.Strapi): Promise<number> {
  const { config, provider } = mailer();
  if (!config.enabled || !provider) return 0;
  return runAsSystem('email', async () => {
    const rows: any[] = await strapi.documents(LOG_UID as any).findMany({
      filters: { status: 'failed', attempts: { $lt: MAX_ATTEMPTS } },
      sort: ['createdAt:asc'],
      limit: 20,
    } as any);
    let sent = 0;
    for (const row of rows) {
      if ((await attempt(strapi, provider, row)) === 'sent') sent += 1;
    }
    return sent;
  });
}

async function safely(strapi: Core.Strapi, label: string, fn: () => Promise<EmailOutcome>): Promise<EmailOutcome> {
  try {
    return await fn();
  } catch (error) {
    strapi.log.error(`[email] ${label}: ${(error as Error).message}`);
    return 'failed';
  }
}

async function loadOrder(strapi: Core.Strapi, reference: string): Promise<any> {
  return strapi.documents('api::order.order' as any).findFirst({
    filters: { reference },
    populate: { items: true, shippingAddress: true },
  } as any);
}

/** Web orders only: a marketplace customer is the marketplace's to contact. */
const emailable = (order: any): boolean => Boolean(order && order.channel === 'web' && order.email);

/** A payment event confirmed the order (paid), or confirmed it is waiting for funds (not paid). */
export function notifyOrderConfirmed(strapi: Core.Strapi, reference: string, options: { paid: boolean }): Promise<EmailOutcome> {
  return safely(strapi, `order confirmation ${reference}`, async () => {
    if (!emailEnabled()) return 'disabled';
    const order = await loadOrder(strapi, reference);
    if (!emailable(order)) return 'skipped';
    const b = await brand(strapi);
    const url = orderUrl(order);

    const first = await deliver(strapi, {
      dedupeKey: `order_confirmation:${reference}`,
      kind: 'order_confirmation',
      audience: 'customer',
      to: order.email,
      orderReference: reference,
      rendered: orderConfirmation(b, order, { paid: options.paid, orderUrl: url }),
    });
    // The order was already confirmed while its payment was pending; this is
    // the funds arriving.
    if (first === 'duplicate' && options.paid) {
      return deliver(strapi, {
        dedupeKey: `payment_confirmation:${reference}`,
        kind: 'payment_confirmation',
        audience: 'customer',
        to: order.email,
        orderReference: reference,
        rendered: paymentConfirmation(b, order, { orderUrl: url }),
      });
    }
    return first;
  });
}

export function notifyShipped(strapi: Core.Strapi, reference: string): Promise<EmailOutcome> {
  return safely(strapi, `shipping notification ${reference}`, async () => {
    if (!emailEnabled()) return 'disabled';
    const order = await loadOrder(strapi, reference);
    if (!emailable(order) || order.status !== 'shipped') return 'skipped';
    return deliver(strapi, {
      dedupeKey: `shipping_notification:${reference}`,
      kind: 'shipping_notification',
      audience: 'customer',
      to: order.email,
      orderReference: reference,
      rendered: shippingNotification(await brand(strapi), order, { orderUrl: orderUrl(order) }),
    });
  });
}

/** `refundKey` distinguishes one refund of an order from the next (the provider's refund id, or the running total). */
export function notifyRefunded(strapi: Core.Strapi, reference: string, refund: { amount: unknown; refundKey: string }): Promise<EmailOutcome> {
  return safely(strapi, `refund confirmation ${reference}`, async () => {
    if (!emailEnabled()) return 'disabled';
    const order = await loadOrder(strapi, reference);
    if (!emailable(order)) return 'skipped';
    return deliver(strapi, {
      dedupeKey: `refund_confirmation:${reference}:${refund.refundKey}`,
      kind: 'refund_confirmation',
      audience: 'customer',
      to: order.email,
      orderReference: reference,
      rendered: refundConfirmation(await brand(strapi), order, {
        amount: refund.amount,
        full: order.paymentStatus === 'refunded',
        orderUrl: orderUrl(order),
      }),
    });
  });
}

/**
 * Something needs a person: a payment that failed, an amount or mode that did
 * not match, stock sold twice, a dispute, a refund the processor rejected.
 * `eventKey` makes the alert unique to the occurrence, so a redelivered
 * webhook does not page anyone twice.
 */
export function alertAdmins(strapi: Core.Strapi, alert: { kind: string; orderReference?: string; message: string; eventKey: string }): Promise<EmailOutcome> {
  return safely(strapi, `admin alert ${alert.kind}`, async () => {
    const { config } = mailer();
    if (!config.enabled) return 'disabled';
    if (config.adminTo.length === 0) return 'skipped';
    const rendered = adminAlert({ name: storeName(env()) }, { ...alert, adminUrl: `${publicOrigin(env())}/admin` });
    let outcome: EmailOutcome = 'skipped';
    for (const to of config.adminTo) {
      const result = await deliver(strapi, {
        dedupeKey: `admin_alert:${alert.kind}:${alert.eventKey}:${to}`,
        kind: 'admin_alert',
        audience: 'admin',
        to,
        orderReference: alert.orderReference,
        rendered,
      });
      if (outcome !== 'sent') outcome = result;
    }
    return outcome;
  });
}
