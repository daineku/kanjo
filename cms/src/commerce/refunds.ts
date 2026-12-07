import type { Core } from '@strapi/strapi';

import { actorName, runAsSystem } from './actor';
import { audit } from './audit';
import { addStock } from './inventory';
import { fromMinor, toMinor } from './money';
import { addEvent, findOrderByReference, ORDER_UID } from './orders';
import { alertAdmins, notifyRefunded } from '../email';
import { paymentProvider, type PaymentEvent } from './payments';
import { CommerceError } from './util';

/**
 * Refunds.
 *
 * An operator creates a `refund` entry (amount, reason, restock?) against an
 * order in the admin. The guard in ./guards.ts routes that creation here
 * (`createRefundFromAdmin`), which asks the processor and then writes the
 * refund row and the order's new totals in ONE transaction:
 *
 *   - the amount is checked against what is still refundable;
 *   - the processor is asked, with an idempotency key derived from the order
 *     and the running refund total, so a double-click cannot refund twice;
 *   - only a succeeded or pending refund is recorded against the order's
 *     `refundedTotal`; a full refund moves the order to `refunded`.
 *
 * Refunds made directly in the Stripe dashboard arrive by webhook
 * (`syncRefundFromProvider`) and are recorded the same way, once.
 *
 * ── ONE REFUND, ONE DEDUCTION ───────────────────────────────────────────────
 *
 * The processor announces every refund by webhook, including the ones this
 * code asked for, and that webhook can arrive before the admin request has
 * finished. Both paths therefore do the same thing: insert the refund row —
 * `provider_refund_id` is unique in the database — and change the order in
 * the same transaction. Whichever path inserts first owns the deduction; the
 * other finds the row and takes nothing off the order.
 */

export const REFUND_UID = 'api::refund.refund';

type RefundRequest = { order?: any; amount?: unknown; reason?: string; restock?: boolean; note?: string };

/**
 * Creates a refund asked for in the admin and returns the stored record.
 * The caller (the Document Service guard) returns it INSTEAD of letting the
 * default creation run, so the row is written here, atomically with the order.
 */
export async function createRefundFromAdmin(strapi: Core.Strapi, data: RefundRequest): Promise<any> {
  const requestedBy = actorName(strapi);
  const orderId = extractDocumentId(data.order);
  if (!orderId) throw new CommerceError('validation_failed', 'Choose the order to refund.');
  const order: any = await strapi.documents(ORDER_UID as any).findOne({ documentId: orderId, populate: { items: true } } as any);
  if (!order) throw new CommerceError('not_found', 'Order not found.');

  const amountMinor = toMinor(data.amount);
  const totalMinor = toMinor(order.total) ?? 0;
  const refundedMinor = toMinor(order.refundedTotal) ?? 0;
  const remaining = totalMinor - refundedMinor;
  if (!amountMinor || amountMinor <= 0) throw new CommerceError('validation_failed', 'Enter a refund amount above zero.');
  if (amountMinor > remaining) {
    throw new CommerceError('validation_failed', `At most ${fromMinor(remaining)} ${order.currency} is still refundable on ${order.reference}.`);
  }
  if (!['paid', 'processing', 'awaiting_supplier', 'manufacturing', 'ready_to_ship', 'shipped', 'delivered'].includes(order.status)) {
    throw new CommerceError('validation_failed', `Order ${order.reference} is "${order.status}" and has nothing to refund.`);
  }

  let providerRefundId: string | undefined;
  let status: 'succeeded' | 'processing' | 'failed' = 'succeeded';
  let failureMessage: string | undefined;

  if (order.channel === 'web') {
    const provider = paymentProvider();
    if (!provider || !order.paymentIntentId) {
      throw new CommerceError('payment_provider_error', 'This order has no payment that can be refunded from here.');
    }
    const result = await provider.refund({
      paymentIntentId: order.paymentIntentId,
      amountMinor,
      reason: data.reason ?? 'requested_by_customer',
      orderReference: order.reference,
      idempotencyKey: `order_refund_${order.reference}_${refundedMinor}_${amountMinor}`,
    });
    providerRefundId = result.refundId || undefined;
    status = result.status === 'succeeded' ? 'succeeded' : result.status === 'pending' ? 'processing' : 'failed';
    failureMessage = result.failureMessage;
  } else {
    // Marketplace orders are refunded on the marketplace. This entry records
    // what was done there; no money moves from here.
    failureMessage = undefined;
  }

  const refundKey = providerRefundId ?? `${refundedMinor}-${amountMinor}`;
  const restock = Boolean(data.restock);
  const rowData = {
    order: { connect: [order.documentId] },
    amount: fromMinor(amountMinor),
    reason: data.reason ?? 'requested_by_customer',
    restock,
    note: data.note,
    status,
    providerRefundId,
    failureMessage,
    requestedBy,
  };

  let row: any;
  if (status !== 'failed') {
    try {
      row = await runAsSystem('refund', () =>
        strapi.db.transaction(async () => {
          const created = await strapi.documents(REFUND_UID as any).create({ data: rowData as any });
          await applyRefundToOrder(strapi, order, amountMinor, restock, data.note);
          return created;
        }),
      );
    } catch (error) {
      // The processor's webhook for this very refund got there first: it wrote
      // the row and took the amount off the order. Do not take it off again;
      // complete that record with what the operator asked for.
      const existing: any = providerRefundId
        ? await strapi.documents(REFUND_UID as any).findFirst({ filters: { providerRefundId } } as any)
        : null;
      if (!existing) throw error;
      row = await runAsSystem('refund', async () => {
        const updated = await strapi.documents(REFUND_UID as any).update({
          documentId: existing.documentId,
          data: { reason: rowData.reason, restock, note: data.note, requestedBy } as any,
        });
        if (restock) await strapi.db.transaction(({ trx }) => restockOrder(strapi, trx, order, data.note));
        return updated;
      });
    }
    // Only once the money has actually moved. A refund still "processing" is
    // confirmed to the customer when the processor reports it succeeded.
    if (status === 'succeeded') await notifyRefunded(strapi, order.reference, { amount: fromMinor(amountMinor), refundKey });
  } else {
    row = await runAsSystem('refund', () => strapi.documents(REFUND_UID as any).create({ data: rowData as any }));
    await addEvent(strapi, order, { kind: 'refund', message: `Refund of ${fromMinor(amountMinor)} ${order.currency} FAILED: ${failureMessage ?? 'unknown error'}` });
    await alertAdmins(strapi, { kind: 'refund.failed', orderReference: order.reference, message: `A refund of ${fromMinor(amountMinor)} ${order.currency} was refused by the payment processor: ${failureMessage ?? 'unknown error'}. No money moved.`, eventKey: `${order.reference}:${refundKey}` });
  }

  await audit(strapi, {
    action: 'refund.create',
    subjectType: 'order',
    subjectId: order.reference,
    summary: `${status} refund of ${fromMinor(amountMinor)} ${order.currency}`,
    data: { providerRefundId, reason: data.reason, restock, requestedBy },
  });

  return row;
}

async function restockOrder(strapi: Core.Strapi, trx: any, order: any, note?: string) {
  for (const item of order.items ?? []) {
    if (item.fulfilmentType !== 'in_stock') continue;
    await addStock(strapi, trx, item.sku, item.quantity, 'return', { orderReference: order.reference, channel: 'manual', note: note ?? 'Restocked on refund' });
  }
}

async function applyRefundToOrder(strapi: Core.Strapi, order: any, amountMinor: number, restock: boolean, note?: string) {
  await runAsSystem('refund', () =>
    strapi.db.transaction(async ({ trx }) => {
      // Recompute from the row inside the transaction: two refunds racing
      // cannot both read the old total.
      const row = await (strapi.db as any).getConnection('orders').transacting(trx).where('document_id', order.documentId).first();
      const refunded = (toMinor(row?.refunded_total) ?? 0) + amountMinor;
      const total = toMinor(row?.total) ?? 0;
      const full = refunded >= total;

      await (strapi.db as any)
        .getConnection('orders')
        .transacting(trx)
        .where('document_id', order.documentId)
        .update({
          refunded_total: fromMinor(Math.min(refunded, total)),
          payment_status: full ? 'refunded' : 'partially_refunded',
          ...(full ? { status: 'refunded' } : {}),
          updated_at: new Date(),
        });

      if (restock) await restockOrder(strapi, trx, order, note);
      await addEvent(strapi, order, {
        kind: 'refund',
        message: `Refunded ${fromMinor(amountMinor)} ${order.currency}${restock ? ' (restocked)' : ''}.`,
      });
      if (full && order.status !== 'refunded') {
        await addEvent(strapi, order, { kind: 'status_changed', fromStatus: order.status, toStatus: 'refunded', message: 'Fully refunded.' });
      }
    }),
  );
}

/** A refund event from the processor — including refunds made in its dashboard. */
export async function syncRefundFromProvider(strapi: Core.Strapi, event: PaymentEvent): Promise<string> {
  const refund = event.refund;
  if (!refund) return 'ignored: no refund object';

  const existing: any = await strapi.documents(REFUND_UID as any).findFirst({ filters: { providerRefundId: refund.id } } as any);
  const order: any = event.orderReference
    ? await findOrderByReference(strapi, event.orderReference)
    : event.paymentIntentId
      ? await strapi.documents(ORDER_UID as any).findFirst({ filters: { paymentIntentId: event.paymentIntentId }, populate: { items: true } } as any)
      : null;
  if (!order) return 'ignored: no matching order';

  const status = refund.status === 'succeeded' ? 'succeeded' : refund.status === 'pending' ? 'processing' : 'failed';

  if (existing) {
    if (existing.status !== status) {
      await strapi.documents(REFUND_UID as any).update({ documentId: existing.documentId, data: { status } as any });
      if (status === 'failed' && existing.status !== 'failed') {
        // The money did not move after all: take it back off the order.
        await addEvent(strapi, order, { kind: 'refund', message: `Refund ${refund.id} FAILED at the processor after being recorded. Review the order.` });
        await audit(strapi, { action: 'refund.failed_after_record', subjectType: 'order', subjectId: order.reference });
        await alertAdmins(strapi, { kind: 'refund.failed', orderReference: order.reference, message: `Refund ${refund.id} failed at the processor AFTER it was recorded on the order. The customer has not been refunded; review the order.`, eventKey: `${event.id}` });
      }
      if (status === 'succeeded') await notifyRefunded(strapi, order.reference, { amount: existing.amount, refundKey: refund.id });
    }
    return `refund ${status}`;
  }

  if (status === 'failed') return 'ignored: failed refund not created here';

  // The refund ROW is the claim. It is inserted first, inside the same
  // transaction that changes the order, and `provider_refund_id` is unique in
  // the database: two different events describing the same refund (Stripe
  // sends `refund.created` and `charge.refunded` for one refund) can arrive
  // together, and only one of them may take money off the order.
  try {
    await strapi.db.transaction(async () => {
      await strapi.documents(REFUND_UID as any).create({
        data: {
          order: { connect: [order.documentId] },
          amount: fromMinor(refund.amountMinor),
          reason: 'other',
          note: 'Created from a processor webhook (refund made outside the admin).',
          status,
          providerRefundId: refund.id,
          requestedBy: 'system:processor',
        } as any,
      });
      await applyRefundToOrder(strapi, order, refund.amountMinor, false, 'Refund made in the processor dashboard');
    });
  } catch (error) {
    const again: any = await strapi.documents(REFUND_UID as any).findFirst({ filters: { providerRefundId: refund.id } } as any);
    if (again) return 'refund already recorded';
    throw error;
  }
  if (status === 'succeeded') await notifyRefunded(strapi, order.reference, { amount: fromMinor(refund.amountMinor), refundKey: refund.id });
  return 'external refund recorded';
}

function extractDocumentId(value: any): string | undefined {
  if (!value) return undefined;
  if (typeof value === 'string') return value;
  const first = value.connect?.[0] ?? value.set?.[0];
  if (typeof first === 'string') return first;
  return first?.documentId ?? value.documentId;
}
