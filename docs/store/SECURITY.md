# Security model, and what the PostgreSQL run found

What changed in the production-hardening pass, why, and how each rule is
tested. Every claim here has a test named beside it; nothing below was
verified against a real Stripe or TikTok account.

## 1. Verified Purchase needs proof of the order

**The defect.** A review was labelled *Verified purchase* when an order existed
for the email address typed into the review form. Anyone who knew a customer's
email could post a "verified" review in their name.

**The rule now.** The label belongs to an *order*, and the reviewer must prove
they hold it by presenting the order reference **and** an order token:

| Token | Who has it |
|---|---|
| Checkout token | The browser that placed the order (kept in its local storage) |
| Link token | Anyone holding an order email: `…/orders/<ref>?t=<token>` |

The link token is an HMAC of the order reference and its stored token hash
under a server secret (`ORDER_LINK_SECRET`, default `APP_KEYS`). It can be
recomputed for any later email, is useless for any other order, and is never
stored.

- With proof, on a non-test order containing that product, the review is
  **linked** (`orderReference` is stored) and is verified once the order is
  shipped or delivered.
- Without proof the review is still accepted — unlabelled.
- An unknown reference, a wrong token, a test order and an order without the
  product are indistinguishable to the caller.
- One linked review per order per product.
- An operator cannot type an order reference into a review and cannot tick
  *Verified purchase* on an unlinked one.

There is no customer account system, and none is needed for this.

*Tests:* `reviews` suite in `cms/tests/commerce.e2e.test.js`; browser run: the
buyer's review was linked, an impostor's with the same email and reference was
not.

## 2. Checkout fails closed on configuration

Checkout opens only when **both** hold: a usable payment mode, and
`STOREFRONT_ORIGIN` set to a bare https origin. Previously an unset origin
allowed any https return URL. Now:

- no origin → `checkout_disabled` before any input is read; nothing is reserved;
- the catalogue reports `checkoutEnabled: false`, so the site shows no button;
- `http://localhost` is accepted outside production only;
- the boot log states the configuration in one line and logs an error if
  payment credentials exist without a valid origin.

*Tests:* `checkout configuration fails closed`; `storefront origin` unit tests.

## 3. Test and live never cross

| Layer | Rule |
|---|---|
| Keys | A test key on `NODE_ENV=production` is refused unless `STORE_ALLOW_TEST_PAYMENTS=true` (staging). The mock provider is refused in production outright |
| Orders | Every order records the provider and mode it was created under (`isTest`, `paymentProvider`) — immutable from the admin |
| Events | A live process ignores test events and a test process ignores live ones |
| Payment | An event whose mode or provider differs from the **order's** never marks it paid; it is recorded, audited and alerted |
| Reporting | Test orders are excluded from analytics, cannot verify a review, are labelled TEST on the order page and in every email subject |

**Deployment rule this cannot enforce for you:** staging (test keys) and
production (live keys) must be separate deployments with separate databases and
separate webhook signing secrets. See [ENVIRONMENTS.md](ENVIRONMENTS.md).

*Tests:* `test and live payments never cross`; `payment environment isolation`.

## 4. Fulfillment Partner permissions are verified, not assumed

At every boot the role definition is applied, **read back**, and compared:

| Result | Meaning |
|---|---|
| `safe` | The stored permissions grant nothing beyond the definition |
| `revoked` | They granted more (another content type, another action, an extra field, an unrestricted field list), or could not be written. All of the role's permissions are removed and the event is audited. The partner sees nothing until it is fixed; the store keeps running |
| boot aborted | They granted more **and** could not be revoked |

A *missing* permission is only logged: it makes the partner's screen less
useful, not less safe.

*Tests:* `fulfillment role` (including a deliberately widened role being
revoked); `fulfillment role verification` unit tests.

## 5. Client addresses, rate limits, customer data

- **Proxy IP.** The website derives the visitor address from platform headers
  in a fixed order (`x-vercel-forwarded-for` only on Vercel, then `x-real-ip`,
  then the first `x-forwarded-for` hop) and discards anything that is not
  shaped like an address. The CMS reads it only on routes behind the storefront
  token. Requests with no usable address share one bucket.
- **Order lookup.** Besides the per-address limit, email guesses are capped
  **per order** (10 per 15 minutes) whatever address they come from. A valid
  token is never throttled.
- **What an order lookup returns.** Status, lines, totals, city/country and
  tracking. Never the email, street address, phone or payment identifiers.
- **Fulfillment Partner** cannot read the customer's email, payment
  identifiers, costs, suppliers, refunds, reviews, settings or logs.
- **Staff alert emails** carry an order reference and what went wrong — no
  customer details.
- **Limits are in process memory.** Correct for one CMS process, which is what
  Strapi's admin and cron assume. If the CMS is ever scaled out, move them to
  the database.

Residual risk, stated plainly: an order can still be *viewed* with its
reference plus the email it was placed with. The reference has 40 bits of
randomness and guesses are capped per order; the view exposes no email and no
street address. Tightening this further means emailing a one-time link for
every lookup, which needs the email provider to be live.

## 6. PostgreSQL: what was run and what it found

**Run.** The complete end-to-end suite (66 tests) passes on PostgreSQL 18.4 as
well as SQLite: checkout, stock reservation, parallel purchases, refunds,
webhook idempotency, late payments, and every order state transition. Each
suite creates its own schema and drops it; three consecutive boots in
production mode created nothing outside that schema.

    cd cms
    TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/store_test npm run test:postgres

**Finding: Strapi's `unique` is not a database constraint.** On PostgreSQL the
generated tables had a primary key and no other unique index.
`"unique": true` is a SELECT-then-INSERT validation, so two simultaneous
requests both pass. Webhook de-duplication, one-email-per-event and
one-row-per-SKU all depended on it.

**Fix.** `cms/src/commerce/integrity.ts` creates real unique indexes at every
boot, after Strapi's schema sync, and refuses to start if it cannot:

| Index | Protects |
|---|---|
| `payment_events(event_id)` | Webhook idempotency |
| `orders(reference)` | Order identity |
| `email_logs(dedupe_key)` | One email per event |
| `inventory_items(sku)` | The conditional stock update |
| `refunds(provider_refund_id)` *partial* | One record per processor refund |
| `orders(channel, external_order_id)` *partial* | One order per marketplace order |
| `reviews(order_reference, product_document_id)` *partial* | One verified review per order line |

A related race was fixed with it: two different events for the same processor
refund could both take money off the order. The refund row is now inserted
first, in the same transaction, as the claim.

*Tests:* `database integrity under concurrency` — ten simultaneous deliveries
of one paid event, six different events for one payment, four for one refund,
twelve shoppers for three units, a payment racing an expiry.

**Not verified:** Supabase specifically (its pooler, its PostgreSQL version —
CI uses 17), and behaviour under real network latency.

## 7. Does LAPFIRE need its own database project?

**Yes — for the store. Recommended before the first real order.**

| Constraint | Shared project (a schema beside the studio site) | Dedicated project |
|---|---|---|
| Blast radius of a leaked key | The studio site's public key can write to its own tables, which have row-level security disabled (per that repository's docs). A project-level service key reaches every schema, including customer addresses and orders | Store data is reachable only with store credentials |
| Backups and restore | One point-in-time restore rewinds both sites. Restoring the store after a bad deploy would roll back the studio site, and the reverse | Independent |
| Connection limits | Strapi holds a pool; a spike on either site starves the other | Independent |
| Migrations | Strapi alters its tables at boot. Contained to its schema (verified), but it runs with DDL rights in a database it does not own | Contained by construction |
| Compliance | Customer personal data (names, addresses, emails) sits in a project whose access list was set for a portfolio site | Access list is the store's |
| Ownership | The store is a LAPFIRE business with its own operating partner; the project belongs to the studio | Can be transferred or billed separately |
| Cost | None | One more project (a free tier is enough for staging; production needs backups, so a paid plan) |
| Effort | None | Create project, schema and login; nothing to migrate — the store has no data yet |

The cost is one project and no migration, because nothing exists yet. Waiting
turns this into a data migration with customers in it.

The website's content row (`public.thekanjo_site`) is a separate question and
does **not** need to move: it holds no customer data and already has
row-level security with no policies.

Nothing in the shared project was read or changed during this work.
