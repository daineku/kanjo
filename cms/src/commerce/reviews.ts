import type { Core } from '@strapi/strapi';

import { loadCatalogIndex, loadSettings } from './catalog';
import { env, publicOrigin } from './config';
import { decodeImage, storeImages } from './uploads';
import { cleanEmail, cleanString, CommerceError, hashIp, provesOrderOwnership } from './util';

/**
 * Product reviews: genuine, moderated, and honestly labelled.
 *
 * ── NOTHING IS PUBLISHED UNTIL A PERSON APPROVES IT ─────────────────────────
 *
 * A submission is stored `pending`. Only `approved` reviews are returned to
 * the storefront, counted in the rating, or emitted in structured data. There
 * is no seed data for this content type and there never will be.
 *
 * ── "VERIFIED PURCHASE" NEEDS PROOF OF THE ORDER, NOT AN EMAIL ADDRESS ─────
 *
 * Anyone can type somebody else's email address into a form, so an email is
 * never evidence of a purchase. The label is tied to an ORDER, and the
 * reviewer has to prove they hold that order:
 *
 *   - the order reference, AND
 *   - an order token: the one issued to the buyer's browser at checkout, or
 *     the one in the links of the order emails (./util.ts `orderLinkToken`).
 *
 * With both, and a line for this exact product on a non-test order, the review
 * is LINKED to the order (`orderReference` is stored). It is labelled verified
 * once that order is shipped or delivered. Without proof the review is still
 * accepted — as an ordinary, unlabelled review.
 *
 * `orderReference` on a review is therefore written by this module only. An
 * operator cannot set or change it, and cannot tick "verified" on a review
 * that was never linked (./guards.ts).
 *
 * One linked review per order per product: an order cannot be reused to
 * verify a second review of the same item.
 *
 * ── ONE REVIEW PER PERSON PER PRODUCT ───────────────────────────────────────
 *
 * The same email cannot review the same product twice (any status). Combined
 * with the per-IP rate limit and the honeypot, that is the duplicate and
 * flood control; moderation is the rest.
 */

const REVIEW_UID = 'api::review.review';
const REPORT_UID = 'api::review-report.review-report';
const QUALIFYING = ['shipped', 'delivered'];

export type OrderLink = { reference: string; shipped: boolean };

/** The order a review is linked to still exists, is real, and contains the product. */
export async function linkedOrder(strapi: Core.Strapi, reference: string | undefined, productDocumentId: string): Promise<{ order: any; link: OrderLink } | undefined> {
  if (!reference || !/^[A-Z0-9-]{6,40}$/.test(reference)) return undefined;
  const order: any = await strapi.documents('api::order.order' as any).findFirst({
    filters: { reference },
    populate: { items: true },
  } as any);
  if (!order || order.isTest === true) return undefined;
  if (!(order.items ?? []).some((item: any) => item.productDocumentId === productDocumentId)) return undefined;
  return { order, link: { reference: order.reference, shipped: QUALIFYING.includes(order.status) } };
}

/**
 * Proves the reviewer holds the order. Returns undefined — indistinguishably —
 * for an unknown reference, a wrong token, a test order, or an order without
 * this product, so the endpoint cannot be used to probe for order references.
 */
export async function proveOrderLink(
  strapi: Core.Strapi,
  reference: string | undefined,
  token: string | undefined,
  productDocumentId: string,
): Promise<OrderLink | undefined> {
  if (!reference || !token) return undefined;
  const found = await linkedOrder(strapi, reference, productDocumentId);
  if (!found || !provesOrderOwnership(found.order, token)) return undefined;
  return found.link;
}

export async function submitReview(strapi: Core.Strapi, body: any, ip?: string) {
  const settings = await loadSettings(strapi);
  if (!settings.reviewsEnabled) throw new CommerceError('validation_failed', 'Reviews are closed.', 403);

  const index = await loadCatalogIndex(strapi);
  const slug = cleanString(body.productSlug, 200);
  const product = index.products.find((p: any) => p.slug === slug);
  if (!product) throw new CommerceError('not_found', 'Product not found.', 404);
  if (product.isSample) throw new CommerceError('validation_failed', 'Sample products cannot be reviewed.');

  const fields: Record<string, string> = {};
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) fields.rating = 'Choose a rating from 1 to 5.';
  const reviewBody = cleanString(body.body, 4000);
  if (!reviewBody || reviewBody.length < 20) fields.body = 'Write at least 20 characters.';
  const authorName = cleanString(body.authorName, 60);
  if (!authorName) fields.authorName = 'Enter the name to show with your review.';
  const email = cleanEmail(body.email);
  if (!email) fields.email = 'Enter a valid email address. It is never shown.';
  const photos = Array.isArray(body.photos) ? body.photos.slice(0, 4) : [];
  if (photos.length > 3) fields.photos = 'Up to three photos.';
  if (Object.keys(fields).length > 0) throw new CommerceError('validation_failed', 'Some details need attention.', 400, { fields });

  const duplicate = await strapi.documents(REVIEW_UID as any).count({
    filters: { email, productDocumentId: product.documentId },
  } as any);
  if (duplicate > 0) throw new CommerceError('duplicate', 'You have already reviewed this product.', 409);

  const decoded = photos.map(decodeImage);
  const link = await proveOrderLink(
    strapi,
    cleanString(body.orderReference, 40)?.toUpperCase(),
    cleanString(body.orderToken, 200),
    product.documentId,
  );
  if (link) {
    const reused = await strapi.documents(REVIEW_UID as any).count({
      filters: { orderReference: link.reference, productDocumentId: product.documentId },
    } as any);
    if (reused > 0) throw new CommerceError('duplicate', 'This order has already been used to review this product.', 409);
  }
  const photoIds = await storeImages(strapi, decoded, 'review');

  await strapi.documents(REVIEW_UID as any).create({
    data: {
      productDocumentId: product.documentId,
      productSlug: product.slug,
      productName: product.name,
      rating,
      title: cleanString(body.title, 120),
      body: reviewBody,
      authorName,
      email,
      photos: photoIds,
      status: 'pending',
      verifiedPurchase: Boolean(link?.shipped),
      orderReference: link?.reference,
      submittedAt: new Date().toISOString(),
      ipHash: hashIp(ip),
    } as any,
  });
  return { status: 'pending' as const, purchaseLinked: Boolean(link) };
}

export async function productReviews(strapi: Core.Strapi, slug: string) {
  const index = await loadCatalogIndex(strapi);
  const product = index.products.find((p: any) => p.slug === slug);
  if (!product) throw new CommerceError('not_found', 'Product not found.', 404);

  const rows: any[] = await strapi.documents(REVIEW_UID as any).findMany({
    filters: { productDocumentId: product.documentId, status: 'approved' },
    sort: ['submittedAt:desc'],
    populate: { photos: true },
    limit: 100,
  } as any);
  if (rows.length === 0) return { reviews: [] };

  const distribution: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  let total = 0;
  for (const row of rows) {
    distribution[row.rating - 1] += 1;
    total += row.rating;
  }
  const origin = publicOrigin(env());
  return {
    summary: { average: Math.round((total / rows.length) * 10) / 10, count: rows.length, distribution },
    reviews: rows.map((row) => ({
      id: row.documentId,
      rating: row.rating,
      title: row.title || undefined,
      body: row.body,
      authorName: row.authorName,
      submittedAt: row.submittedAt ?? row.createdAt,
      verifiedPurchase: row.verifiedPurchase === true,
      photos: (row.photos ?? [])
        .filter((photo: any) => photo.width && photo.height)
        .map((photo: any) => ({
          url: String(photo.url).startsWith('/') ? `${origin}${photo.url}` : photo.url,
          width: photo.width,
          height: photo.height,
          alt: `Customer photo for ${row.productName ?? 'this product'}`,
        })),
      adminReply: row.adminReply ? { body: row.adminReply, repliedAt: row.adminRepliedAt || undefined } : undefined,
    })),
  };
}

const AUTO_HIDE_REPORTS = 3;

/**
 * An abuse report. Three distinct reporters pull a review back to `pending`
 * for re-moderation — the reviewer is not told, and a person decides.
 */
export async function reportReview(strapi: Core.Strapi, reviewId: string, body: any, ip?: string) {
  const review: any = await strapi.documents(REVIEW_UID as any).findOne({ documentId: reviewId } as any);
  if (!review || review.status !== 'approved') throw new CommerceError('not_found', 'Review not found.', 404);
  const reason = ['spam', 'offensive', 'fake', 'off_topic', 'other'].includes(body.reason) ? body.reason : 'other';
  const ipHash = hashIp(ip);

  if (ipHash) {
    const already = await strapi.documents(REPORT_UID as any).count({ filters: { reviewDocumentId: reviewId, ipHash } } as any);
    if (already > 0) return { ok: true };
  }
  await strapi.documents(REPORT_UID as any).create({
    data: { reviewDocumentId: reviewId, reason, detail: cleanString(body.detail, 1000), ipHash } as any,
  });
  const reports = (review.reportCount ?? 0) + 1;
  await strapi.documents(REVIEW_UID as any).update({
    documentId: reviewId,
    data: { reportCount: reports, ...(reports >= AUTO_HIDE_REPORTS ? { status: 'pending' } : {}) } as any,
  });
  return { ok: true };
}
