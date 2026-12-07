import type { Core } from '@strapi/strapi';

/**
 * The two operating roles, created in the admin at boot if they do not exist.
 *
 *   OWNER / PLATFORM ADMINISTRATOR — use Strapi's built-in Super Admin. It is
 *   the only role that can manage users, roles, API tokens and settings, which
 *   is exactly what the owner needs and nobody else should have.
 *
 *   FULFILLMENT PARTNER — this file. Least privilege:
 *     orders           read + update, and only the fulfilment fields (status,
 *                      carrier, tracking, shipped/delivered dates, actual
 *                      shipping cost, internal notes). Not the email; not
 *                      payment identifiers. The guard (./guards.ts) further
 *                      restricts which status moves are possible.
 *     order events     read
 *     inventory        read + update of on-hand / thresholds / location / notes
 *     movements        read
 *     products         read, and update of the fulfilment fields only
 *                      (weight, dimensions, HS code, handling days, shipping
 *                      class). No price, no cost, no supplier, no publish.
 *     shipping         read zones and rates
 *     sourcing/builds  read + update status and notes (they quote the work)
 *   Nothing else: no reviews, no suppliers, no imports, no analytics, no
 *   TikTok, no settings, no refunds (money is the owner's decision).
 *
 * Field lists are re-applied on every boot, so a role edited by hand in the
 * admin is put back to this definition. That is deliberate: the definition
 * lives in code review, not in a settings screen. To change it, change this
 * file.
 */

const CM = 'plugin::content-manager.explorer';

type Permission = { action: string; subject: string; properties?: { fields?: string[] }; conditions?: string[] };

const read = (subject: string, fields?: string[]): Permission => ({ action: `${CM}.read`, subject, ...(fields ? { properties: { fields } } : {}) });
const update = (subject: string, fields: string[]): Permission => ({ action: `${CM}.update`, subject, properties: { fields } });

const ORDER_ITEM_READ = [
  'productDocumentId', 'productSlug', 'productName', 'sku', 'variantLabel', 'categoryName', 'quantity',
  'unitPrice', 'listUnitPrice', 'lineTotal', 'fulfilmentType', 'weightGrams', 'hsCode', 'countryOfOrigin', 'externalLineId',
];
const ORDER_READ = [
  'reference', 'status', 'channel', 'customerName', 'shippingAddress', 'currency', 'total',
  // The order lines WITHOUT `unitCostEstimate`: what to pick and pack, not the margin.
  ...ORDER_ITEM_READ.map((field) => `items.${field}`),
  'shippingCarrier', 'shippingService', 'incoterm', 'shippingZoneCode', 'trackingNumber', 'trackingUrl',
  'shippedAt', 'deliveredAt', 'shippingCostActual', 'totalWeightGrams', 'customerNote', 'internalNotes',
  'placedAt', 'paidAt', 'paymentStatus', 'isTest', 'events',
];
const ORDER_UPDATE = ['status', 'shippingCarrier', 'trackingNumber', 'trackingUrl', 'shippedAt', 'deliveredAt', 'shippingCostActual', 'internalNotes'];

const PRODUCT_READ = [
  'name', 'slug', 'sku', 'brand', 'category', 'productType', 'condition', 'availability', 'madeToOrder',
  'variants', 'weightGrams', 'lengthMm', 'widthMm', 'heightMm', 'shippingClass', 'hsCode', 'handlingDays',
  'internationalShipping', 'restrictedCountries', 'countryOfOrigin', 'mainImage',
];
const PRODUCT_UPDATE = ['weightGrams', 'lengthMm', 'widthMm', 'heightMm', 'shippingClass', 'hsCode', 'handlingDays'];

export const FULFILLMENT_PERMISSIONS: Permission[] = [
  read('api::order.order', ORDER_READ),
  update('api::order.order', ORDER_UPDATE),
  // Not `data` (payment identifiers) and not `actor` (other staff's addresses).
  read('api::order-event.order-event', ['order', 'orderReference', 'kind', 'fromStatus', 'toStatus', 'message']),
  read('api::inventory-item.inventory-item'),
  update('api::inventory-item.inventory-item', ['onHand', 'lowStockThreshold', 'location', 'stockVerifiedAt', 'notes']),
  read('api::inventory-movement.inventory-movement'),
  read('api::product.product', PRODUCT_READ),
  update('api::product.product', PRODUCT_UPDATE),
  read('api::shipping-zone.shipping-zone'),
  read('api::shipping-rate.shipping-rate'),
  read('api::sourcing-request.sourcing-request'),
  update('api::sourcing-request.sourcing-request', ['status', 'internalNotes']),
  read('api::build-inquiry.build-inquiry'),
  update('api::build-inquiry.build-inquiry', ['status', 'internalNotes']),
];

export const FULFILLMENT_ROLE = {
  code: 'kanjo-fulfillment-partner',
  name: 'Fulfillment Partner',
  description: 'Thai operating partner: orders, packing, shipping, tracking and stock. Managed in code (cms/src/commerce/roles.ts).',
};

type StoredPermission = { action?: string; subject?: string | null; properties?: { fields?: string[] | null } | null; conditions?: unknown[] | null };

/**
 * What the role can do BEYOND its definition. Empty means safe.
 *
 * Pure, so it is tested without a database. The comparison is deliberately
 * one-sided: a permission that is MISSING makes the partner's screen less
 * useful and is only reported; a permission that is EXTRA — another action,
 * another content type, a field outside the list, or a field list that came
 * back empty and therefore means "every field" — is a privilege the definition
 * never granted. A nested path (`shippingAddress.city`) is covered by its
 * granted parent; a parent (`items`) is NOT covered by a granted child
 * (`items.sku`).
 */
export function unsafePermissions(expected: Permission[], actual: StoredPermission[]): string[] {
  const problems: string[] = [];
  for (const stored of actual) {
    const label = `${stored.action} on ${stored.subject ?? '(no subject)'}`;
    const wanted = expected.find((permission) => permission.action === stored.action && permission.subject === stored.subject);
    if (!wanted) {
      problems.push(`unexpected permission: ${label}`);
      continue;
    }
    const allowed = wanted.properties?.fields;
    if (!allowed) continue; // the definition grants every field of this type
    const fields = stored.properties?.fields;
    if (!Array.isArray(fields)) {
      problems.push(`${label} is not restricted to a field list`);
      continue;
    }
    // A stored path is covered when it IS a granted field or lies under one
    // (`shippingAddress.city` under `shippingAddress`). A parent of a granted
    // path is not: `items` would expose every line field, cost included.
    const covered = (field: string) => allowed.some((granted) => field === granted || field.startsWith(`${granted}.`));
    const extra = fields.map(String).filter((field) => !covered(field));
    if (extra.length > 0) problems.push(`${label} exposes extra fields: ${extra.join(', ')}`);
  }
  return problems;
}

export function missingPermissions(expected: Permission[], actual: StoredPermission[]): string[] {
  return expected
    .filter((permission) => !actual.some((stored) => stored.action === permission.action && stored.subject === permission.subject))
    .map((permission) => `${permission.action} on ${permission.subject}`);
}

export async function storedRolePermissions(strapi: Core.Strapi, roleId: number | string): Promise<StoredPermission[]> {
  return (await (strapi.service('admin::permission') as any).findMany({ where: { role: { id: roleId } } })) as StoredPermission[];
}

/**
 * Applies the role definition, then READS IT BACK and checks it.
 *
 * Assigning is not proof: Strapi sanitises what it is given, a failed write
 * can leave an older, wider set in place, and a role edited by hand between
 * boots may hold anything. So the stored permissions are compared with the
 * definition on every boot, and the outcome is one of three:
 *
 *   safe      the role grants nothing beyond the definition.
 *   revoked   it granted more, or could not be written; every permission of
 *             the role has been removed. The partner can sign in and see
 *             nothing until this is fixed. The store keeps running.
 *   (throws)  it granted more AND could not be revoked. The CMS refuses to
 *             boot rather than run with an account that may see customer data
 *             it should not.
 */
export async function ensureRoles(strapi: Core.Strapi, definition: Permission[] = FULFILLMENT_PERMISSIONS): Promise<'safe' | 'revoked'> {
  const roles = strapi.service('admin::role') as any;
  let role: any;
  let problems: string[];
  try {
    role = await roles.findOne({ code: FULFILLMENT_ROLE.code });
    if (!role) role = await roles.create(FULFILLMENT_ROLE);
    await roles.assignPermissions(
      role.id,
      definition.map((permission) => ({
        action: permission.action,
        subject: permission.subject,
        properties: permission.properties ?? {},
        conditions: permission.conditions ?? [],
      })),
    );
    const stored = await storedRolePermissions(strapi, role.id);
    // Judged against the canonical definition, whatever was just written.
    problems = unsafePermissions(FULFILLMENT_PERMISSIONS, stored);
    const missing = missingPermissions(FULFILLMENT_PERMISSIONS, stored);
    if (missing.length > 0) strapi.log.warn(`[roles] Fulfillment Partner is missing: ${missing.join('; ')}`);
  } catch (error) {
    problems = [`the role could not be applied: ${(error as Error).message}`];
  }

  if (problems.length === 0) return 'safe';

  strapi.log.error(`[roles] Fulfillment Partner permissions are NOT as defined: ${problems.join('; ')}. Revoking the role's permissions.`);
  try {
    if (!role) role = await roles.findOne({ code: FULFILLMENT_ROLE.code });
    if (role) {
      await roles.assignPermissions(role.id, []);
      const left = await storedRolePermissions(strapi, role.id);
      if (left.length > 0) throw new Error(`${left.length} permission(s) remain after revocation`);
    }
  } catch (error) {
    throw new Error(
      `[roles] Fulfillment Partner permissions are unsafe (${problems.join('; ')}) and could not be revoked: ${(error as Error).message}. Refusing to start.`,
    );
  }
  return 'revoked';
}
