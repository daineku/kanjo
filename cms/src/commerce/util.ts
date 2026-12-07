import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Thrown by commerce code; the storefront controller maps it to an HTTP response. */
export class CommerceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'CommerceError';
  }
}

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** Constant-time string equality that does not leak length through timing. */
export function safeEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a).digest();
  const db = createHash('sha256').update(b).digest();
  return timingSafeEqual(da, db);
}

// Crockford base32 without I, L, O, U: unambiguous when read over the phone.
const REF_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * The prefix of NEW order references. `LF` (LAPFIRE) unless ORDER_REFERENCE_PREFIX
 * says otherwise. Existing orders keep whatever prefix they were created with:
 * a reference is looked up as an opaque string, never parsed.
 */
export function orderReferencePrefix(env: Record<string, string | undefined> = process.env): string {
  const raw = (env.ORDER_REFERENCE_PREFIX ?? '').trim().toUpperCase();
  return /^[A-Z0-9]{2,6}$/.test(raw) ? raw : 'LF';
}

/** An order reference such as `LF-7F3K9Q2M`. 40 bits of randomness; uniqueness is also enforced by the database. */
export function newOrderReference(prefix = orderReferencePrefix()): string {
  const bytes = randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i += 1) out += REF_ALPHABET[bytes[i]! % 32];
  return `${prefix}-${out}`;
}

export const newAccessToken = () => randomBytes(32).toString('base64url');

/**
 * The secret behind order links. APP_KEYS is always present on a running
 * Strapi; ORDER_LINK_SECRET lets it be rotated independently.
 */
function orderLinkSecret(env: Record<string, string | undefined> = process.env): string | undefined {
  const secret = (env.ORDER_LINK_SECRET ?? env.APP_KEYS ?? '').trim();
  return secret.length >= 16 ? secret : undefined;
}

/**
 * A second, DERIVABLE proof of order ownership, for links in emails.
 *
 * The checkout token is random and only its hash is stored, so it cannot be
 * put in an email sent later (shipping, refund). This one is an HMAC over the
 * order's reference and its stored token hash: the server can recompute it at
 * any time, nobody without the server secret can, and it is useless for any
 * other order. Returns undefined when no secret is configured — a link is then
 * simply not offered.
 */
export function orderLinkToken(order: { reference: string; accessTokenHash?: string | null }): string | undefined {
  const secret = orderLinkSecret();
  if (!secret || !order.accessTokenHash) return undefined;
  return createHmac('sha256', secret).update(`order-link:${order.reference}:${order.accessTokenHash}`).digest('base64url');
}

/** True when `token` is this order's checkout token or its derived link token. */
export function provesOrderOwnership(order: { reference: string; accessTokenHash?: string | null }, token: string | undefined): boolean {
  if (!token || !order.accessTokenHash) return false;
  if (safeEqual(sha256(token), order.accessTokenHash)) return true;
  const link = orderLinkToken(order);
  return Boolean(link && safeEqual(token, link));
}

/**
 * A visitor's IP, hashed with a server secret before it is stored.
 *
 * Reviews and enquiries keep this so a flood from one address can be seen and
 * removed together. The raw address is never written to the database.
 */
export function hashIp(ip: string | undefined): string | undefined {
  if (!ip) return undefined;
  const salt = process.env.APP_KEYS || 'store';
  return sha256(`${salt}:${ip}`).slice(0, 32);
}

export function cleanString(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  // Strip control characters; collapse nothing else — the text is rendered as
  // text by the storefront, never as HTML.
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (cleaned === '') return undefined;
  return cleaned.slice(0, max);
}

const EMAIL = /^[^\s@<>()"',;:\\]+@[^\s@<>()"',;:\\]+\.[^\s@<>()"',;:\\]{2,}$/;

export function cleanEmail(value: unknown): string | undefined {
  const text = cleanString(value, 254);
  if (!text || !EMAIL.test(text)) return undefined;
  return text.toLowerCase();
}

/** ISO 3166-1 alpha-2. Format only; whether we ship there is the shipping module's question. */
export function cleanCountry(value: unknown): string | undefined {
  const text = cleanString(value, 2)?.toUpperCase();
  return text && /^[A-Z]{2}$/.test(text) ? text : undefined;
}

export function splitList(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return value
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

export function countryList(value: unknown): string[] {
  return splitList(value)
    .map((code) => code.toUpperCase())
    .filter((code) => /^[A-Z]{2}$/.test(code));
}
