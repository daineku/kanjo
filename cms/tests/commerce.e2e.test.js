/**
 * The Kanjo Parts — commerce end-to-end tests.
 *
 * Real Strapi, real database (throwaway SQLite), real HTTP routes, MOCK
 * payment provider. See ./harness.js for what that does and does not prove.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { startStrapi, lib, asAdmin } = require('./harness');

let ctx;
let strapi;
let api;
let sign;
const runAsSystem = (fn) => lib('commerce/actor').runAsSystem('test', fn);

async function webhook(event) {
  const raw = JSON.stringify(event);
  return api('POST', '/payments/webhook/mock', raw, { 'x-mock-signature': sign(ctx.WEBHOOK_SECRET, raw), authorization: '' });
}

async function vehicle(chassis) {
  return strapi.documents('api::vehicle.vehicle').findFirst({ filters: { chassisCode: chassis } });
}

async function category(slug) {
  return strapi.documents('api::category.category').findFirst({ filters: { slug } });
}

let skuCounter = 0;
/** Creates and publishes a VALID product. Returns the published document. */
async function product(overrides = {}, { stock, publish = true } = {}) {
  skuCounter += 1;
  const cat = await category('interior-shift-knobs');
  const brand =
    (await strapi.documents('api::brand.brand').findFirst({ filters: { slug: 'test-brand' } })) ??
    (await strapi.documents('api::brand.brand').create({ data: { name: 'Test Brand', slug: 'test-brand' } }));
  const sku = overrides.sku ?? `T-${skuCounter}`;
  const doc = await strapi.documents('api::product.product').create({
    data: {
      name: `Test Part ${skuCounter}`,
      slug: `test-part-${skuCounter}`,
      sku,
      brand: { connect: [brand.documentId] },
      category: { connect: [cat.documentId] },
      productType: 'part',
      authenticity: 'genuine_aftermarket',
      condition: 'new',
      shortDescription: 'A test part.',
      description: 'A test part with a description long enough to pass the thin-content rule for publication in the store.',
      price: 50,
      currency: 'USD',
      availability: 'in_stock',
      weightGrams: 500,
      hsCode: '8708.99',
      imageRights: 'not_cleared',
      reviewStatus: 'approved',
      provenance: 'Test fixture.',
      costPrice: 20,
      supplierReference: 'SECRET-REF',
      sourceUrl: 'https://supplier.example/secret',
      ...overrides,
    },
  });
  if (!publish) return doc;
  await strapi.documents('api::product.product').publish({ documentId: doc.documentId });
  if (stock !== undefined) {
    await strapi.db.getConnection('inventory_items').where('sku', sku).update({ on_hand: stock });
  }
  lib('commerce/catalog').invalidateCatalog();
  return strapi.documents('api::product.product').findOne({ documentId: doc.documentId, status: 'published', populate: { variants: true } });
}

async function stockOf(sku) {
  const row = await strapi.db.getConnection('inventory_items').where('sku', sku).first();
  return { onHand: Number(row.on_hand), reserved: Number(row.reserved) };
}

const ADDRESS = { name: 'Test Buyer', line1: '1 Test Street', city: 'Testville', postalCode: '12345', country: 'US' };

async function checkout(items, extra = {}) {
  const quote = await api('POST', '/cart/quote', { items, country: 'US' });
  const shippingOptionId = quote.body.shippingOptions?.[0]?.id;
  return api('POST', '/checkout', {
    items,
    email: 'buyer@example.test',
    address: ADDRESS,
    shippingOptionId,
    acceptTerms: true,
    successUrl: 'http://localhost:3000/checkout/success',
    cancelUrl: 'http://localhost:3000/checkout/cancelled',
    ...extra,
  });
}

async function order(reference) {
  return strapi.documents('api::order.order').findFirst({ filters: { reference }, populate: { items: true } });
}

before(async () => {
  ctx = await startStrapi('commerce');
  ({ strapi, api } = ctx);
  sign = lib('commerce/payments/mock').signMockEvent;

  await runAsSystem(async () => {
    const settings = await strapi.documents('api::store-setting.store-setting').findFirst({});
    await strapi.documents('api::store-setting.store-setting').update({ documentId: settings.documentId, data: { checkoutEnabled: true } });
    const zone = await strapi.documents('api::shipping-zone.shipping-zone').findFirst({ filters: { code: 'us' } });
    await strapi.documents('api::shipping-zone.shipping-zone').update({ documentId: zone.documentId, data: { enabled: true } });
    await strapi.documents('api::shipping-rate.shipping-rate').create({
      data: { zone: { connect: [zone.documentId] }, carrier: 'dhl', serviceName: 'Express (TEST RATE)', minWeightGrams: 0, maxWeightGrams: 30000, price: 40, currency: 'USD', incoterm: 'DAP', verified: true, verifiedSource: 'test fixture', enabled: true },
    });
    // An UNVERIFIED rate that must never be quoted.
    await strapi.documents('api::shipping-rate.shipping-rate').create({
      data: { zone: { connect: [zone.documentId] }, carrier: 'fedex', serviceName: 'Unverified', minWeightGrams: 0, maxWeightGrams: 30000, price: 1, currency: 'USD', incoterm: 'DAP', verified: false, enabled: true },
    });
  });
});

after(async () => {
  await ctx?.stop();
});

describe('structure seed', () => {
  it('creates the category tree, the five chassis, and disabled zones without rates', async () => {
    assert.equal(await strapi.documents('api::category.category').count({ filters: { parent: { $null: true } } }), 8);
    assert.ok(await category('rare-jdm-parts-discontinued-parts'));
    for (const chassis of ['EF', 'EG', 'EK', 'DC2', 'EP3']) assert.ok(await vehicle(chassis), chassis);
    const ca = await strapi.documents('api::shipping-zone.shipping-zone').findFirst({ filters: { code: 'ca' }, populate: { rates: true } });
    assert.equal(ca.enabled, false);
    assert.equal(ca.rates.length, 0);
    assert.equal(await strapi.documents('api::product.product').count({}), 0, 'boot never creates products');
  });
});

describe('storefront API access', () => {
  it('refuses requests without the storefront token', async () => {
    const response = await api('GET', '/catalog', undefined, { authorization: 'Bearer wrong' });
    assert.equal(response.status, 403);
  });
});

describe('publication rules', () => {
  it('refuses to publish an unapproved, thin, unweighed product', async () => {
    const draft = await product({ reviewStatus: 'draft', description: 'short', weightGrams: null }, { publish: false });
    await assert.rejects(
      () => strapi.documents('api::product.product').publish({ documentId: draft.documentId }),
      (error) => /approved/.test(error.message) && /80 characters/.test(error.message) && /weight/.test(error.message),
    );
  });

  it('refuses images whose rights are not cleared', async () => {
    const problems = lib('commerce/validation').productPublishProblems(
      { name: 'x', sku: 'X1', reviewStatus: 'approved', category: 1, authenticity: 'custom_made', condition: 'new', shortDescription: 's', description: 'd'.repeat(90), availability: 'out_of_stock', mainImage: { id: 1 }, imageRights: 'not_cleared' },
      { storeCurrency: 'USD', skusInUseElsewhere: new Set() },
    );
    assert.ok(problems.some((p) => /Image rights/.test(p)));
  });

  it('refuses a SKU already used by another product', async () => {
    await product({ sku: 'DUP-1' });
    const second = await product({ sku: 'DUP-1' }, { publish: false });
    await assert.rejects(() => strapi.documents('api::product.product').publish({ documentId: second.documentId }), /already belongs/);
  });

  it('creates a zero-stock inventory record on publish', async () => {
    const p = await product();
    assert.deepEqual(await stockOf(p.sku), { onHand: 0, reserved: 0 });
  });
});

describe('catalogue', () => {
  it('never exposes cost, supplier, source or provenance fields', async () => {
    const p = await product({}, { stock: 3 });
    const catalog = await api('GET', '/catalog');
    assert.equal(catalog.status, 200);
    const detail = await api('GET', `/products/${p.slug}`);
    const text = JSON.stringify([catalog.body, detail.body]);
    for (const secret of ['SECRET-REF', 'supplier.example', 'costPrice', 'Test fixture.', 'provenance', 'sourceUrl']) {
      assert.ok(!text.includes(secret), `leaked ${secret}`);
    }
    assert.equal(detail.body.product.price.amount, 5000);
    assert.equal(detail.body.product.availability, 'in_stock');
  });

  it('computes availability from stock, not from the editor\'s label', async () => {
    const p = await product({ availability: 'in_stock' }, { stock: 0 });
    const detail = await api('GET', `/products/${p.slug}`);
    assert.equal(detail.body.product.availability, 'out_of_stock');
    assert.equal(detail.body.product.purchasable, false);
  });

  it('hides sample products unless explicitly allowed', async () => {
    await product({ isSample: true, name: 'SAMPLE hidden' });
    const catalog = await api('GET', '/catalog');
    assert.ok(!catalog.body.products.some((x) => x.isSample));
  });

  it('only lists countries with a VERIFIED rate', async () => {
    const catalog = await api('GET', '/catalog');
    assert.deepEqual(catalog.body.settings.shippingCountries, ['US']);
  });

  it('serves structured fitment with explicit status', async () => {
    const eg = await vehicle('EG');
    const p = await product({ fitments: [{ vehicle: { connect: [eg.documentId] }, status: 'conditional', yearFrom: 1992, yearTo: 1995, notes: 'Hatch only' }] }, { stock: 1 });
    const detail = await api('GET', `/products/${p.slug}`);
    const [fit] = detail.body.product.fitmentDetails;
    assert.equal(fit.chassisCode, 'EG');
    assert.equal(fit.status, 'conditional');
    assert.equal(fit.yearFrom, 1992);
  });

  it('redirects a renamed product slug', async () => {
    const p = await product({ previousSlugs: 'old-name-slug' }, { stock: 1 });
    const response = await api('GET', '/products/old-name-slug');
    assert.equal(response.status, 404);
    assert.equal(response.body.error.redirectTo, `/parts/${p.slug}`);
  });
});

describe('cart quote', () => {
  it('prices from the database, clamps quantity to stock, and quotes only verified rates', async () => {
    const p = await product({ price: 30, discountPrice: 25 }, { stock: 2 });
    const quote = await api('POST', '/cart/quote', { items: [{ sku: p.sku, quantity: 5, price: 1 }], country: 'US' });
    assert.equal(quote.status, 200);
    const [line] = quote.body.lines;
    assert.equal(line.quantity, 2);
    assert.ok(line.issues.includes('quantity_reduced'));
    assert.equal(line.unitPrice.amount, 2500, 'the browser\'s price is ignored');
    assert.equal(quote.body.shippingOptions.length, 1);
    assert.equal(quote.body.shippingOptions[0].serviceName, 'Express (TEST RATE)');
    assert.equal(quote.body.canCheckout, false, 'a reduced quantity needs the customer to look again');
  });

  it('offers no rate for a country without a verified zone', async () => {
    const p = await product({}, { stock: 2 });
    const quote = await api('POST', '/cart/quote', { items: [{ sku: p.sku, quantity: 1 }], country: 'CA' });
    assert.equal(quote.body.shippingOptions.length, 0);
    assert.equal(quote.body.shippingUnavailableReason, 'country_not_served');
  });

  it('drops unknown SKUs', async () => {
    const quote = await api('POST', '/cart/quote', { items: [{ sku: 'NOPE', quantity: 1 }] });
    assert.deepEqual(quote.body.removedSkus, ['NOPE']);
  });
});

describe('checkout → payment → stock', () => {
  it('reserves stock, snapshots the order, and commits on payment exactly once', async () => {
    const p = await product({ price: 100 }, { stock: 3 });
    const response = await checkout([{ sku: p.sku, quantity: 2 }]);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const { reference, accessToken, checkoutUrl } = response.body;
    assert.match(reference, /^LF-[0-9A-Z]{8}$/);
    assert.ok(checkoutUrl.startsWith('http://localhost:3000/checkout/success?ref='));
    assert.deepEqual(await stockOf(p.sku), { onHand: 3, reserved: 2 });

    let o = await order(reference);
    assert.equal(o.status, 'pending_payment');
    assert.equal(Number(o.total), 240, '2 × 100 + 40 shipping');
    assert.equal(o.isTest, true);
    assert.equal(o.items[0].unitCostEstimate, 20);

    // Renaming / repricing the product does not touch the order.
    await strapi.documents('api::product.product').update({ documentId: p.documentId, data: { name: 'Renamed', price: 999 } });

    const paid = { id: 'evt_paid_1', rawType: 'checkout.session.completed', kind: 'paid', orderReference: reference, paymentIntentId: 'pi_mock_1', amountMinor: 24000, currency: 'USD' };
    assert.equal((await webhook(paid)).status, 200);
    assert.equal((await webhook(paid)).status, 200, 'redelivery acknowledged');
    // A DIFFERENT event for the same payment must not commit stock twice.
    assert.equal((await webhook({ ...paid, id: 'evt_paid_2', rawType: 'checkout.session.async_payment_succeeded' })).status, 200);

    o = await order(reference);
    assert.equal(o.status, 'paid');
    assert.equal(o.paymentStatus, 'paid');
    assert.equal(o.items[0].productName, p.name);
    assert.equal(Number(o.items[0].unitPrice), 100);
    assert.deepEqual(await stockOf(p.sku), { onHand: 1, reserved: 0 });

    const movements = await strapi.documents('api::inventory-movement.inventory-movement').findMany({ filters: { orderReference: reference } });
    assert.deepEqual(movements.map((m) => m.kind).sort(), ['reserve', 'sale']);

    const lookup = await api('POST', '/orders/lookup', { reference, token: accessToken });
    assert.equal(lookup.status, 200);
    assert.equal(lookup.body.order.status, 'paid');
    assert.ok(!JSON.stringify(lookup.body).includes('buyer@example.test'), 'no email in the customer view');
    assert.ok(!JSON.stringify(lookup.body).includes('1 Test Street'), 'no street address in the customer view');
    assert.equal((await api('POST', '/orders/lookup', { reference, token: 'wrong' })).status, 404);
    assert.equal((await api('POST', '/orders/lookup', { reference, email: 'BUYER@example.test' })).status, 200);
  });

  it('rejects a webhook with a bad signature', async () => {
    const raw = JSON.stringify({ id: 'evt_forged', kind: 'paid', orderReference: 'LF-XXXXXXXX' });
    const response = await api('POST', '/payments/webhook/mock', raw, { 'x-mock-signature': 'deadbeef', authorization: '' });
    assert.equal(response.status, 400);
  });

  it('does not fulfil when the paid amount does not match', async () => {
    const p = await product({}, { stock: 1 });
    const { body } = await checkout([{ sku: p.sku, quantity: 1 }]);
    await webhook({ id: 'evt_mismatch', rawType: 'checkout.session.completed', kind: 'paid', orderReference: body.reference, amountMinor: 1, currency: 'USD' });
    assert.equal((await order(body.reference)).status, 'pending_payment');
  });

  it('lets exactly one of two simultaneous checkouts take the last unit', async () => {
    const p = await product({}, { stock: 1 });
    const results = await Promise.all([checkout([{ sku: p.sku, quantity: 1 }]), checkout([{ sku: p.sku, quantity: 1 }])]);
    const ok = results.filter((r) => r.status === 200);
    assert.equal(ok.length, 1, JSON.stringify(results.map((r) => r.body)));
    assert.deepEqual(await stockOf(p.sku), { onHand: 1, reserved: 1 });
  });

  it('releases stock when the checkout expires, and reinstates a late payment', async () => {
    const p = await product({}, { stock: 2 });
    const { body } = await checkout([{ sku: p.sku, quantity: 1 }]);
    await webhook({ id: 'evt_exp', rawType: 'checkout.session.expired', kind: 'expired', orderReference: body.reference });
    assert.equal((await order(body.reference)).status, 'cancelled');
    assert.deepEqual(await stockOf(p.sku), { onHand: 2, reserved: 0 });

    await webhook({ id: 'evt_late', rawType: 'checkout.session.completed', kind: 'paid', orderReference: body.reference, amountMinor: 9000, currency: 'USD' });
    assert.equal((await order(body.reference)).status, 'paid');
    assert.deepEqual(await stockOf(p.sku), { onHand: 1, reserved: 0 });
  });

  it('the sweeper cancels reservations whose window passed', async () => {
    const p = await product({}, { stock: 1 });
    const { body } = await checkout([{ sku: p.sku, quantity: 1 }]);
    const o = await order(body.reference);
    await strapi.db.getConnection('orders').where('document_id', o.documentId).update({ reservation_expires_at: new Date(Date.now() - 3600_000) });
    assert.equal(await lib('commerce/checkout').sweepExpiredReservations(strapi), 1);
    assert.deepEqual(await stockOf(p.sku), { onHand: 1, reserved: 0 });
  });

  it('refuses checkout while the owner switch is off', async () => {
    const settings = await strapi.documents('api::store-setting.store-setting').findFirst({});
    await strapi.documents('api::store-setting.store-setting').update({ documentId: settings.documentId, data: { checkoutEnabled: false } });
    lib('commerce/catalog').invalidateCatalog();
    const p = await product({}, { stock: 1 });
    const response = await checkout([{ sku: p.sku, quantity: 1 }]);
    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, 'checkout_disabled');
    await strapi.documents('api::store-setting.store-setting').update({ documentId: settings.documentId, data: { checkoutEnabled: true } });
    lib('commerce/catalog').invalidateCatalog();
  });

  it('refuses return URLs outside the storefront', async () => {
    const p = await product({}, { stock: 1 });
    const response = await checkout([{ sku: p.sku, quantity: 1 }], { successUrl: 'https://evil.example/x' });
    assert.equal(response.status, 400);
  });
});

async function paidOrder(stock = 3, quantity = 2) {
  const p = await product({ price: 100 }, { stock });
  const { body } = await checkout([{ sku: p.sku, quantity }]);
  const total = (100 * quantity + 40) * 100;
  await webhook({ id: `evt_${body.reference}`, rawType: 'checkout.session.completed', kind: 'paid', orderReference: body.reference, paymentIntentId: `pi_${body.reference}`, amountMinor: total, currency: 'USD' });
  return { p, reference: body.reference, accessToken: body.accessToken, o: await order(body.reference) };
}

describe('admin guards: orders', () => {
  it('blocks hand-marking a web order paid, and enforces the state machine', async () => {
    const p = await product({}, { stock: 1 });
    const { body } = await checkout([{ sku: p.sku, quantity: 1 }]);
    const o = await order(body.reference);
    await assert.rejects(
      () => asAdmin(strapi, () => strapi.documents('api::order.order').update({ documentId: o.documentId, data: { status: 'paid' } })),
      /payment processor/,
    );
  });

  it('requires tracking before shipped, records history, and keeps money immutable', async () => {
    const { o, reference } = await paidOrder();
    const edit = (data) => asAdmin(strapi, () => strapi.documents('api::order.order').update({ documentId: o.documentId, data }));
    await edit({ status: 'processing' });
    await edit({ status: 'ready_to_ship' });
    await assert.rejects(() => edit({ status: 'shipped' }), /tracking number/);
    await edit({ status: 'shipped', trackingNumber: 'JD0123', total: 1, items: [] });
    await assert.rejects(() => edit({ status: 'processing' }), /cannot go from "shipped"/);

    const after = await order(reference);
    assert.equal(after.status, 'shipped');
    assert.equal(Number(after.total), 240, 'total unchanged');
    assert.equal(after.items.length, 1, 'line items unchanged');
    assert.ok(after.shippedAt);
    const events = await strapi.documents('api::order-event.order-event').findMany({ filters: { orderReference: reference } });
    assert.ok(events.some((e) => e.toStatus === 'shipped' && e.actor === 'admin:owner@example.test'));
    assert.ok(events.some((e) => e.kind === 'tracking'));
  });

  it('refuses deleting a paid order and editing ledgers', async () => {
    const { o } = await paidOrder();
    // Mock-paid orders are test orders (deletable); make this one a real record.
    await strapi.db.getConnection('orders').where('document_id', o.documentId).update({ is_test: false });
    await assert.rejects(() => asAdmin(strapi, () => strapi.documents('api::order.order').delete({ documentId: o.documentId })), /cannot be deleted/);
    await assert.rejects(
      () => asAdmin(strapi, () => strapi.documents('api::audit-log.audit-log').create({ data: { action: 'forged' } })),
      /written by the system/,
    );
  });
});

describe('refunds', () => {
  it('partial then full refund, with restock, through the admin', async () => {
    const { o, reference, p } = await paidOrder(3, 2);
    const refund = (amount, restock = false) =>
      asAdmin(strapi, () => strapi.documents('api::refund.refund').create({ data: { order: { connect: [o.documentId] }, amount, reason: 'requested_by_customer', restock } }));

    await assert.rejects(() => refund(500), /still refundable/);
    await refund(40);
    let after = await order(reference);
    assert.equal(after.paymentStatus, 'partially_refunded');
    assert.equal(after.status, 'paid');

    await refund(200, true);
    after = await order(reference);
    assert.equal(after.status, 'refunded');
    assert.equal(Number(after.refundedTotal), 240);
    assert.deepEqual(await stockOf(p.sku), { onHand: 3, reserved: 0 });
    await assert.rejects(() => refund(1), /has nothing to refund|still refundable/);
  });

  it('records a refund made in the processor dashboard exactly once', async () => {
    const { reference } = await paidOrder(2, 1);
    const event = { id: 'evt_ext_refund', rawType: 'refund.created', kind: 'refund', orderReference: reference, refund: { id: 're_ext_1', amountMinor: 3000, currency: 'USD', status: 'succeeded' } };
    await webhook(event);
    await webhook({ ...event, id: 'evt_ext_refund_2', rawType: 'refund.updated' });
    const after = await order(reference);
    assert.equal(Number(after.refundedTotal), 30);
    assert.equal(after.paymentStatus, 'partially_refunded');
  });
});

describe('inventory guards', () => {
  it('records admin stock edits in the ledger and protects the reserved counter', async () => {
    const p = await product({}, { stock: 5 });
    const item = await strapi.documents('api::inventory-item.inventory-item').findFirst({ filters: { sku: p.sku } });
    await asAdmin(strapi, () => strapi.documents('api::inventory-item.inventory-item').update({ documentId: item.documentId, data: { onHand: 8, reserved: 99 } }));
    assert.deepEqual(await stockOf(p.sku), { onHand: 8, reserved: 0 });
    const [adjust] = await strapi.documents('api::inventory-movement.inventory-movement').findMany({ filters: { sku: p.sku, kind: 'adjustment' } });
    assert.equal(adjust.quantity, 3);
  });
});

describe('marketplace orders', () => {
  it('imports once, takes stock, and reports oversell instead of going negative', async () => {
    const { importMarketplaceOrder } = lib('commerce/orders');
    const p = await product({}, { stock: 1 });
    const input = { channel: 'tiktok_shop', externalOrderId: 'TT-1', status: 'paid', customerName: 'TT Buyer', currency: 'USD', items: [{ sku: p.sku, quantity: 2, unitPriceMinor: 5000, productName: 'x' }], shippingMinor: 0, totalMinor: 10000 };
    const first = await importMarketplaceOrder(strapi, input);
    const second = await importMarketplaceOrder(strapi, input);
    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.equal(second.reference, first.reference);
    assert.equal(first.conflicts.length, 1);
    assert.deepEqual(await stockOf(p.sku), { onHand: 0, reserved: 0 });
  });
});

describe('reviews', () => {
  const submit = (body) => api('POST', '/reviews', { rating: 5, body: 'Fits perfectly and the finish is excellent quality.', authorName: 'R', elapsedMs: 5000, ...body });
  const reviewsOf = (p) => strapi.documents('api::review.review').findMany({ filters: { productDocumentId: p.documentId }, sort: ['createdAt:asc'] });
  const makeReal = (o) => strapi.db.getConnection('orders').where('document_id', o.documentId).update({ is_test: false });
  const ship = async (o) => {
    await asAdmin(strapi, () => strapi.documents('api::order.order').update({ documentId: o.documentId, data: { status: 'ready_to_ship' } }));
    await asAdmin(strapi, () => strapi.documents('api::order.order').update({ documentId: o.documentId, data: { status: 'shipped', trackingNumber: 'X1' } }));
  };

  it('rejects honeypot and too-fast submissions', async () => {
    const p = await product({}, { stock: 1 });
    assert.equal((await submit({ productSlug: p.slug, email: 'a@example.test', website: 'spam' })).status, 400);
    assert.equal((await submit({ productSlug: p.slug, email: 'a@example.test', elapsedMs: 100 })).status, 400);
  });

  it('never treats an email address, or an order reference, as proof of purchase', async () => {
    const { o, p, reference } = await paidOrder(2, 1);
    await makeReal(o);
    await ship(o);

    // Somebody who knows the buyer's email AND the order reference, but does
    // not hold the order: accepted as an ordinary review, never linked.
    const impostor = await submit({ productSlug: p.slug, email: 'buyer@example.test', orderReference: reference });
    assert.equal(impostor.status, 200);
    assert.equal(impostor.body.purchaseLinked, false);
    const wrongToken = await submit({ productSlug: p.slug, email: 'second@example.test', orderReference: reference, orderToken: 'not-the-token' });
    assert.equal(wrongToken.body.purchaseLinked, false);

    const rows = await reviewsOf(p);
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.verifiedPurchase, false);
      assert.equal(row.orderReference ?? null, null);
      // ...and an operator cannot make it verified, with or without typing the reference in.
      await assert.rejects(
        () => asAdmin(strapi, () => strapi.documents('api::review.review').update({ documentId: row.documentId, data: { verifiedPurchase: true, orderReference: reference } })),
        /cannot be set by hand/,
      );
    }
    const after = await reviewsOf(p);
    assert.ok(after.every((row) => !row.verifiedPurchase && !row.orderReference));
  });

  it('links a review to the order with the checkout token, and verifies it only once shipped', async () => {
    const { o, p, reference, accessToken } = await paidOrder(2, 1);
    await makeReal(o);

    const early = await submit({ productSlug: p.slug, email: 'someone-else@example.test', orderReference: reference, orderToken: accessToken });
    assert.equal(early.status, 200);
    assert.equal(early.body.purchaseLinked, true, 'the token, not the email, is the proof');
    assert.equal((await submit({ productSlug: p.slug, email: 'someone-else@example.test' })).status, 409, 'one review per email per product');
    assert.equal(
      (await submit({ productSlug: p.slug, email: 'third@example.test', orderReference: reference, orderToken: accessToken })).status,
      409,
      'an order verifies one review of a product, not several',
    );

    const [review] = await reviewsOf(p);
    assert.equal(review.status, 'pending');
    assert.equal(review.orderReference, reference);
    assert.equal(review.verifiedPurchase, false, 'paid but not shipped: not yet verified');
    assert.equal((await api('GET', `/products/${p.slug}/reviews`)).body.reviews.length, 0, 'pending is invisible');

    await assert.rejects(
      () => asAdmin(strapi, () => strapi.documents('api::review.review').update({ documentId: review.documentId, data: { verifiedPurchase: true } })),
      /shipped or delivered/,
    );
    await ship(o);
    await asAdmin(strapi, () => strapi.documents('api::review.review').update({ documentId: review.documentId, data: { verifiedPurchase: true, status: 'approved', adminReply: 'Thanks!' } }));

    const visible = await api('GET', `/products/${p.slug}/reviews`);
    assert.equal(visible.body.reviews.length, 1);
    assert.equal(visible.body.reviews[0].verifiedPurchase, true);
    assert.equal(visible.body.summary.count, 1);
    assert.ok(!JSON.stringify(visible.body).includes('example.test'));
    assert.ok(!JSON.stringify(visible.body).includes(reference), 'the order reference is not public');
    assert.equal(visible.body.reviews[0].adminReply.body, 'Thanks!');

    lib('commerce/catalog').invalidateCatalog();
    const detail = await api('GET', `/products/${p.slug}`);
    assert.deepEqual(detail.body.product.rating, { average: 5, count: 1 });
  });

  it('accepts the link token from an order email, verified at once for a shipped order', async () => {
    const { o, p, reference } = await paidOrder(2, 1);
    await makeReal(o);
    await ship(o);
    const linkToken = lib('commerce/util').orderLinkToken(await order(reference));
    assert.ok(linkToken);
    assert.equal((await api('POST', '/orders/lookup', { reference, token: linkToken })).status, 200, 'the same token opens the order');

    const response = await submit({ productSlug: p.slug, email: 'buyer@example.test', orderReference: reference, orderToken: linkToken });
    assert.equal(response.body.purchaseLinked, true);
    const [review] = await reviewsOf(p);
    assert.equal(review.verifiedPurchase, true);

    // A token is good for its own order only.
    const other = await paidOrder(2, 1);
    await makeReal(other.o);
    const crossed = await submit({ productSlug: other.p.slug, email: 'buyer@example.test', orderReference: other.reference, orderToken: linkToken });
    assert.equal(crossed.body.purchaseLinked, false);
  });

  it('does not link a review to a test order, or to an order without the product', async () => {
    const test = await paidOrder(2, 1); // mock provider: a test order
    assert.equal((await submit({ productSlug: test.p.slug, email: 'buyer@example.test', orderReference: test.reference, orderToken: test.accessToken })).body.purchaseLinked, false);

    const real = await paidOrder(2, 1);
    await makeReal(real.o);
    const unrelated = await product({}, { stock: 1 });
    assert.equal((await submit({ productSlug: unrelated.slug, email: 'buyer@example.test', orderReference: real.reference, orderToken: real.accessToken })).body.purchaseLinked, false);
  });
});

describe('enquiries', () => {
  it('stores a sourcing request and a build inquiry', async () => {
    const s = await api('POST', '/sourcing-requests', { fullName: 'A', email: 'a@example.test', country: 'GB', vehicle: 'Civic EK9 1998', requestedPart: 'Type R front lip', elapsedMs: 4000 });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    const b = await api('POST', '/build-inquiries', { fullName: 'B', email: 'b@example.test', destinationCountry: 'IE', preferredChassis: 'EG6', budgetRange: '15k–25k USD', intendedUse: 'track', elapsedMs: 4000 });
    assert.equal(b.status, 200);
    const invalid = await api('POST', '/sourcing-requests', { fullName: 'A', email: 'nope', elapsedMs: 4000 });
    assert.equal(invalid.status, 400);
    assert.ok(invalid.body.error.fields.email);
  });
});

describe('fulfillment role', () => {
  const roles = lib('commerce/roles');
  const roleId = async () => (await strapi.service('admin::role').findOne({ code: roles.FULFILLMENT_ROLE.code })).id;

  it('is applied at boot and, read back, grants nothing beyond its definition', async () => {
    const stored = await roles.storedRolePermissions(strapi, await roleId());
    assert.ok(stored.length >= roles.FULFILLMENT_PERMISSIONS.length);
    assert.deepEqual(roles.unsafePermissions(roles.FULFILLMENT_PERMISSIONS, stored), []);
    assert.deepEqual(roles.missingPermissions(roles.FULFILLMENT_PERMISSIONS, stored), []);
  });

  it('exists with no access to refunds, suppliers, costs, emails or payment identifiers', async () => {
    const stored = await roles.storedRolePermissions(strapi, await roleId());
    const subjects = new Set(stored.map((permission) => permission.subject));
    for (const forbidden of ['api::refund.refund', 'api::supplier.supplier', 'api::review.review', 'api::payment-event.payment-event', 'api::email-log.email-log', 'api::audit-log.audit-log', 'api::store-setting.store-setting']) {
      assert.ok(!subjects.has(forbidden), forbidden);
    }
    const orderRead = stored.find((permission) => permission.subject === 'api::order.order' && permission.action.endsWith('.read'));
    const top = new Set(orderRead.properties.fields.map((field) => field.split('.')[0]));
    for (const hidden of ['email', 'paymentIntentId', 'paymentSessionId', 'accessTokenHash', 'paymentFee']) assert.ok(!top.has(hidden), hidden);
    const productRead = stored.find((permission) => permission.subject === 'api::product.product' && permission.action.endsWith('.read'));
    const productTop = new Set(productRead.properties.fields.map((field) => field.split('.')[0]));
    for (const hidden of ['costPrice', 'supplier', 'sourceUrl', 'sourcePrice', 'marginPercent']) assert.ok(!productTop.has(hidden), hidden);
  });

  it('revokes the role when what is stored is wider than the definition, then recovers', async () => {
    const CM = 'plugin::content-manager.explorer';
    const widened = [
      ...roles.FULFILLMENT_PERMISSIONS,
      { action: `${CM}.read`, subject: 'api::refund.refund' },
      { action: `${CM}.delete`, subject: 'api::order.order' },
    ];
    assert.equal(await roles.ensureRoles(strapi, widened), 'revoked');
    assert.equal((await roles.storedRolePermissions(strapi, await roleId())).length, 0, 'locked out, not left wide');

    assert.equal(await roles.ensureRoles(strapi), 'safe');
    assert.deepEqual(roles.unsafePermissions(roles.FULFILLMENT_PERMISSIONS, await roles.storedRolePermissions(strapi, await roleId())), []);
  });

  it('revokes the role when a field list comes back unrestricted', async () => {
    const CM = 'plugin::content-manager.explorer';
    const unrestricted = roles.FULFILLMENT_PERMISSIONS.map((permission) =>
      permission.subject === 'api::order.order' && permission.action === `${CM}.read`
        ? { action: permission.action, subject: permission.subject, properties: { fields: [...permission.properties.fields, 'email', 'paymentIntentId'] } }
        : permission,
    );
    assert.equal(await roles.ensureRoles(strapi, unrestricted), 'revoked');
    assert.equal(await roles.ensureRoles(strapi), 'safe');
  });
});

describe('checkout configuration fails closed', () => {
  const withEnv = async (patch, fn) => {
    const before = Object.fromEntries(Object.keys(patch).map((key) => [key, process.env[key]]));
    Object.assign(process.env, patch);
    lib('commerce/catalog').invalidateCatalog();
    try {
      return await fn();
    } finally {
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      lib('commerce/catalog').invalidateCatalog();
    }
  };

  it('takes no order when STOREFRONT_ORIGIN is unset, and says so in the catalogue', async () => {
    const p = await product({}, { stock: 2 });
    await withEnv({ STOREFRONT_ORIGIN: '' }, async () => {
      const response = await checkout([{ sku: p.sku, quantity: 1 }]);
      assert.equal(response.status, 403);
      assert.equal(response.body.error.code, 'checkout_disabled');
      assert.equal((await api('GET', '/catalog')).body.settings.checkoutEnabled, false);
    });
    assert.deepEqual(await stockOf(p.sku), { onHand: 2, reserved: 0 }, 'nothing was reserved');
    assert.equal((await api('GET', '/catalog')).body.settings.checkoutEnabled, true);
  });

  it('refuses an origin that is not a bare https origin', async () => {
    const p = await product({}, { stock: 1 });
    for (const origin of ['https://shop.example/path', 'ftp://shop.example', 'not a url', 'http://shop.example']) {
      await withEnv({ STOREFRONT_ORIGIN: origin }, async () => {
        assert.equal((await checkout([{ sku: p.sku, quantity: 1 }])).status, 403, origin);
      });
    }
  });

  it('new order references use the configured prefix; old ones still resolve', async () => {
    const p = await product({}, { stock: 3 });
    const old = await checkout([{ sku: p.sku, quantity: 1 }]);
    assert.match(old.body.reference, /^LF-[0-9A-Z]{8}$/);
    await withEnv({ ORDER_REFERENCE_PREFIX: 'zz9' }, async () => {
      const next = await checkout([{ sku: p.sku, quantity: 1 }]);
      assert.match(next.body.reference, /^ZZ9-[0-9A-Z]{8}$/);
      assert.equal((await api('POST', '/orders/lookup', { reference: old.body.reference, token: old.body.accessToken })).status, 200);
    });
  });
});

describe('test and live payments never cross', () => {
  it('a test-mode event cannot pay a live order', async () => {
    const p = await product({}, { stock: 1 });
    const { body } = await checkout([{ sku: p.sku, quantity: 1 }]);
    const o = await order(body.reference);
    // As if this order had been created by a LIVE key.
    await strapi.db.getConnection('orders').where('document_id', o.documentId).update({ is_test: false });
    const response = await webhook({ id: 'evt_mode_1', rawType: 'checkout.session.completed', kind: 'paid', orderReference: body.reference, paymentIntentId: 'pi_mode', amountMinor: 9000, currency: 'USD' });
    assert.equal(response.status, 200, 'acknowledged, so the processor stops retrying');
    const after = await order(body.reference);
    assert.equal(after.status, 'pending_payment');
    assert.equal(after.paymentStatus, 'pending');
    assert.deepEqual(await stockOf(p.sku), { onHand: 1, reserved: 1 }, 'stock was not committed');
    const log = await strapi.documents('api::payment-event.payment-event').findFirst({ filters: { eventId: 'evt_mode_1' } });
    assert.equal(log.message, 'mode mismatch');
  });

  it('an event from another provider cannot pay the order', async () => {
    const p = await product({}, { stock: 1 });
    const { body } = await checkout([{ sku: p.sku, quantity: 1 }]);
    const o = await order(body.reference);
    await strapi.db.getConnection('orders').where('document_id', o.documentId).update({ payment_provider: 'stripe' });
    await webhook({ id: 'evt_prov_1', rawType: 'checkout.session.completed', kind: 'paid', orderReference: body.reference, amountMinor: 9000, currency: 'USD' });
    assert.equal((await order(body.reference)).status, 'pending_payment');
  });

  it('test orders are flagged, and excluded from analytics', async () => {
    const { reference } = await paidOrder(2, 1);
    assert.equal((await order(reference)).isTest, true);
    const range = { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 86_400_000).toISOString() };
    const real = await lib('commerce/analytics').computeAnalytics(strapi, range);
    const withTest = await lib('commerce/analytics').computeAnalytics(strapi, { ...range, includeTest: true });
    assert.notDeepEqual(real, withTest, 'the test order only appears when asked for');
    assert.ok(JSON.stringify(real).length < JSON.stringify(withTest).length || JSON.stringify(real) !== JSON.stringify(withTest));
  });
});

describe('order lookup', () => {
  it('caps email guesses per order, across addresses, and never throttles a valid token', async () => {
    const { reference, accessToken } = await paidOrder(2, 1);
    lib('commerce/ratelimit').resetRateLimits();
    let last;
    for (let attempt = 0; attempt < 11; attempt += 1) {
      // The harness sends a different client address on every request.
      last = await api('POST', '/orders/lookup', { reference, email: `guess${attempt}@example.test` });
    }
    assert.equal(last.status, 429);
    assert.equal((await api('POST', '/orders/lookup', { reference, email: 'buyer@example.test' })).status, 429, 'even the right email, until the window passes');
    assert.equal((await api('POST', '/orders/lookup', { reference, token: accessToken })).status, 200);
    lib('commerce/ratelimit').resetRateLimits();
  });

  it('ignores a client address that is not shaped like one', async () => {
    lib('commerce/ratelimit').resetRateLimits();
    const response = await api('POST', '/cart/quote', { items: [] }, { 'x-store-client-ip': '<script>' });
    assert.equal(response.status, 200);
  });
});

describe('transactional email', () => {
  const email = lib('email/providers');
  const sentTo = (to) => email.memoryOutbox.filter((message) => message.to === to);
  const logFor = (reference) => strapi.documents('api::email-log.email-log').findMany({ filters: { orderReference: reference }, sort: ['createdAt:asc'] });

  it('starting a checkout sends nothing', async () => {
    email.memoryOutbox.length = 0;
    const p = await product({}, { stock: 1 });
    await checkout([{ sku: p.sku, quantity: 1 }], { email: 'nobody@example.test' });
    assert.equal(email.memoryOutbox.length, 0);
  });

  it('confirms a paid order exactly once, however often the webhook is delivered', async () => {
    email.memoryOutbox.length = 0;
    const p = await product({ price: 100 }, { stock: 3 });
    const { body } = await checkout([{ sku: p.sku, quantity: 2 }]);
    const paid = { id: `evt_mail_${body.reference}`, rawType: 'checkout.session.completed', kind: 'paid', orderReference: body.reference, paymentIntentId: `pi_mail_${body.reference}`, amountMinor: 24000, currency: 'USD' };
    await webhook(paid);
    await webhook(paid);
    await webhook({ ...paid, id: `${paid.id}_b`, rawType: 'checkout.session.async_payment_succeeded' });

    const messages = sentTo('buyer@example.test');
    assert.equal(messages.length, 1);
    const [message] = messages;
    assert.match(message.subject, /^\[TEST\] Order confirmed — LAPFIRE Parts LF-/);
    assert.ok(message.text.includes('USD 240.00'));
    assert.ok(message.text.includes('1 Test Street'));
    assert.ok(message.text.includes(`http://localhost:3000/orders/${body.reference}?t=`), 'carries an order link');
    assert.ok(!/kanjo/i.test(message.text + message.html + message.subject), 'no legacy brand');

    // The link in the email opens the order.
    const token = /\?t=([A-Za-z0-9_-]+)/.exec(message.text)[1];
    assert.equal((await api('POST', '/orders/lookup', { reference: body.reference, token })).status, 200);

    const rows = await logFor(body.reference);
    assert.deepEqual(rows.map((row) => [row.kind, row.status, row.attempts]), [['order_confirmation', 'sent', 1]]);
    assert.equal(rows[0].payload ?? null, null, 'the body is not kept after delivery');
  });

  it('a delayed payment gets "awaiting payment", then "payment received"', async () => {
    email.memoryOutbox.length = 0;
    const p = await product({}, { stock: 1 });
    const { body } = await checkout([{ sku: p.sku, quantity: 1 }]);
    await webhook({ id: `evt_pend_${body.reference}`, rawType: 'checkout.session.completed', kind: 'pending', orderReference: body.reference });
    await webhook({ id: `evt_late_${body.reference}`, rawType: 'checkout.session.async_payment_succeeded', kind: 'paid', orderReference: body.reference, amountMinor: 9000, currency: 'USD' });
    assert.deepEqual(
      sentTo('buyer@example.test').map((message) => message.subject.replace(/ — LAPFIRE.*/, '')),
      ['[TEST] Order received — awaiting payment', '[TEST] Payment received'],
    );
  });

  it('sends the shipping notification with tracking, once', async () => {
    const { o, reference } = await paidOrder(2, 1);
    email.memoryOutbox.length = 0;
    await asAdmin(strapi, () => strapi.documents('api::order.order').update({ documentId: o.documentId, data: { status: 'ready_to_ship' } }));
    assert.equal(email.memoryOutbox.length, 0);
    await asAdmin(strapi, () => strapi.documents('api::order.order').update({ documentId: o.documentId, data: { status: 'shipped', trackingNumber: 'TH123456789', trackingUrl: 'https://track.example/TH123456789' } }));
    await asAdmin(strapi, () => strapi.documents('api::order.order').update({ documentId: o.documentId, data: { internalNotes: 'packed by A' } }));
    const messages = sentTo('buyer@example.test');
    assert.equal(messages.length, 1);
    assert.match(messages[0].subject, /Your order has shipped/);
    assert.ok(messages[0].text.includes('TH123456789'));
    assert.ok(messages[0].text.includes('https://track.example/TH123456789'));
    assert.ok(messages[0].text.includes('DHL'));
    assert.ok(!messages[0].text.includes('packed by A'), 'internal notes never leave');
    assert.ok((await logFor(reference)).some((row) => row.kind === 'shipping_notification' && row.status === 'sent'));
  });

  it('confirms a refund, partial then full', async () => {
    const { o } = await paidOrder(3, 2);
    email.memoryOutbox.length = 0;
    await asAdmin(strapi, () => strapi.documents('api::refund.refund').create({ data: { order: { connect: [o.documentId] }, amount: 40, reason: 'requested_by_customer' } }));
    await asAdmin(strapi, () => strapi.documents('api::refund.refund').create({ data: { order: { connect: [o.documentId] }, amount: 200, reason: 'requested_by_customer' } }));
    const subjects = sentTo('buyer@example.test').map((message) => message.subject.replace(/ — LAPFIRE.*/, ''));
    assert.deepEqual(subjects, ['[TEST] A refund has been issued', '[TEST] Your order has been refunded']);
    assert.ok(sentTo('buyer@example.test')[0].text.includes('USD 40.00'));
  });

  it('alerts staff about an amount mismatch, without customer details, once', async () => {
    email.memoryOutbox.length = 0;
    const p = await product({}, { stock: 1 });
    const { body } = await checkout([{ sku: p.sku, quantity: 1 }]);
    const event = { id: `evt_mm_${body.reference}`, rawType: 'checkout.session.completed', kind: 'paid', orderReference: body.reference, amountMinor: 1, currency: 'USD' };
    await webhook(event);
    await webhook(event);
    const alerts = sentTo('ops@store.test');
    assert.equal(alerts.length, 1);
    assert.match(alerts[0].subject, /amount mismatch/);
    assert.ok(alerts[0].text.includes(body.reference));
    assert.ok(!/buyer@example|Test Street|Test Buyer/.test(alerts[0].text + alerts[0].html));
    assert.equal(sentTo('buyer@example.test').length, 0, 'the customer is not told an unpaid order is confirmed');
  });

  it('a provider failure never breaks the payment, and is retried', async () => {
    email.memoryOutbox.length = 0;
    email.failNextMemorySends({ ok: false, error: 'HTTP 503', retryable: true });
    const { reference } = await paidOrder(2, 1);
    assert.equal((await order(reference)).status, 'paid', 'the order is paid regardless');
    let rows = await logFor(reference);
    assert.deepEqual(rows.map((row) => [row.kind, row.status]), [['order_confirmation', 'failed']]);

    email.failNextMemorySends(undefined);
    assert.ok((await lib('email').retryFailedEmails(strapi)) >= 1);
    rows = await logFor(reference);
    assert.deepEqual(rows.map((row) => [row.status, row.attempts]), [['sent', 2]]);
    assert.equal(sentTo('buyer@example.test').length, 1);
  });

  it('a permanent failure is abandoned, not retried forever', async () => {
    email.failNextMemorySends({ ok: false, error: 'HTTP 422 invalid address', retryable: false });
    const { reference } = await paidOrder(2, 1);
    email.failNextMemorySends(undefined);
    const rows = await logFor(reference);
    assert.equal(rows[0].status, 'abandoned');
    assert.equal(await lib('email').retryFailedEmails(strapi), 0);
  });

  it('does nothing at all when email is not configured', async () => {
    const before = process.env.EMAIL_PROVIDER;
    process.env.EMAIL_PROVIDER = '';
    email.memoryOutbox.length = 0;
    try {
      const { reference } = await paidOrder(2, 1);
      assert.equal((await order(reference)).status, 'paid');
      assert.equal(email.memoryOutbox.length, 0);
      assert.equal((await logFor(reference)).length, 0, 'no backlog is queued for later');
    } finally {
      process.env.EMAIL_PROVIDER = before;
    }
  });

  it('the email log cannot be edited from the admin', async () => {
    const row = await strapi.documents('api::email-log.email-log').findFirst({});
    await assert.rejects(() => asAdmin(strapi, () => strapi.documents('api::email-log.email-log').update({ documentId: row.documentId, data: { status: 'sent' } })), /written by the system/);
  });
});

describe('database integrity under concurrency', () => {
  const integrity = lib('commerce/integrity');
  const table = (uid) => {
    const meta = strapi.db.metadata.get(uid);
    const schema = strapi.db.getSchemaName?.();
    const query = strapi.db.connection(meta.tableName);
    return schema ? query.withSchema(schema) : query;
  };

  it('has real unique indexes for every idempotency key', async () => {
    const statements = integrity.uniqueIndexStatements(strapi);
    assert.equal(statements.length, integrity.UNIQUE_INDEXES.length);
    const knex = strapi.db.connection;
    const present =
      ctx.dialect === 'postgres'
        ? (await knex.raw('select indexname as name from pg_indexes where schemaname = current_schema()')).rows.map((row) => row.name)
        : (await knex.raw("select name from sqlite_master where type = 'index'")).map((row) => row.name);
    for (const statement of statements) assert.ok(present.includes(statement.name), `${statement.name} is missing`);
    // Idempotent: a second boot changes nothing and does not fail.
    await integrity.ensureUniqueIndexes(strapi);
  });

  it('refuses to start on an index that exists by name but does not enforce uniqueness', async () => {
    const knex = strapi.db.connection;
    const target = integrity.uniqueIndexStatements(strapi).find((statement) => statement.table === 'payment_events');
    const schema = strapi.db.getSchemaName?.();
    const qualified = (name) => (schema ? `"${schema}"."${name}"` : `"${name}"`);
    const drop = () => knex.raw(`drop index ${ctx.dialect === 'postgres' ? qualified(target.name) : `"${target.name}"`}`);
    await drop();
    try {
      // What a hand-run statement or a botched migration leaves behind: the
      // right name, no uniqueness. `CREATE ... IF NOT EXISTS` is satisfied by it.
      await knex.raw(`create index "${target.name}" on ${qualified('payment_events')} (event_id)`);
      await assert.rejects(() => integrity.ensureUniqueIndexes(strapi), /is not UNIQUE.*Refusing to start/s);
      await drop();
      await knex.raw(`create unique index "${target.name}" on ${qualified('payment_events')} (provider)`).catch(async () => {
        // Rows with the same provider exist: use a column that is unique by construction.
        await knex.raw(`create unique index "${target.name}" on ${qualified('payment_events')} (id)`);
      });
      await assert.rejects(() => integrity.ensureUniqueIndexes(strapi), /instead of \(event_id\).*Refusing to start/s);
    } finally {
      await drop().catch(() => {});
      await integrity.ensureUniqueIndexes(strapi);
    }
    await integrity.verifyUniqueIndexes(strapi);
  });

  it('the database itself refuses a duplicate payment event and a duplicate order reference', async () => {
    const now = new Date();
    const event = { document_id: 'dup-doc-1', provider: 'mock', event_id: 'evt_dup_constraint', event_type: 'x', created_at: now, updated_at: now };
    await table('api::payment-event.payment-event').insert(event);
    await assert.rejects(() => table('api::payment-event.payment-event').insert({ ...event, document_id: 'dup-doc-2' }), /unique|duplicate/i);

    const { reference } = await paidOrder(2, 1);
    await assert.rejects(
      () => table('api::order.order').insert({ document_id: 'dup-order', reference, created_at: now, updated_at: now }),
      /unique|duplicate/i,
    );
  });

  it('ten simultaneous deliveries of one paid event fulfil the order once', async () => {
    const email = lib('email/providers');
    email.memoryOutbox.length = 0;
    const p = await product({ price: 100 }, { stock: 5 });
    const { body } = await checkout([{ sku: p.sku, quantity: 2 }]);
    const paid = { id: `evt_storm_${body.reference}`, rawType: 'checkout.session.completed', kind: 'paid', orderReference: body.reference, paymentIntentId: 'pi_storm', amountMinor: 24000, currency: 'USD' };
    const responses = await Promise.all(Array.from({ length: 10 }, () => webhook(paid)));
    // The first delivery is fulfilled; one that lands while it is still being
    // handled is told to come back (409), never told "done".
    assert.ok(responses.every((response) => response.status === 200 || response.status === 409), JSON.stringify(responses.map((response) => response.status)));
    assert.ok(responses.some((response) => response.status === 200));
    assert.equal((await webhook(paid)).status, 200, 'the redelivery is acknowledged as a duplicate');

    assert.equal((await order(body.reference)).status, 'paid');
    assert.deepEqual(await stockOf(p.sku), { onHand: 3, reserved: 0 }, 'two units left the shelf, once');
    const logged = await strapi.documents('api::payment-event.payment-event').findMany({ filters: { eventId: paid.id } });
    assert.equal(logged.length, 1);
    const sales = await strapi.documents('api::inventory-movement.inventory-movement').findMany({ filters: { orderReference: body.reference, kind: 'sale' } });
    assert.equal(sales.length, 1);
    assert.equal(email.memoryOutbox.filter((message) => message.to === 'buyer@example.test').length, 1, 'one confirmation');
  });

  it('different events for the same payment, arriving together, still fulfil once', async () => {
    const p = await product({ price: 100 }, { stock: 5 });
    const { body } = await checkout([{ sku: p.sku, quantity: 1 }]);
    const base = { rawType: 'checkout.session.completed', kind: 'paid', orderReference: body.reference, paymentIntentId: 'pi_twin', amountMinor: 14000, currency: 'USD' };
    await Promise.all(Array.from({ length: 6 }, (_, n) => webhook({ ...base, id: `evt_twin_${body.reference}_${n}` })));
    assert.equal((await order(body.reference)).status, 'paid');
    assert.deepEqual(await stockOf(p.sku), { onHand: 4, reserved: 0 });
    const sales = await strapi.documents('api::inventory-movement.inventory-movement').findMany({ filters: { orderReference: body.reference, kind: 'sale' } });
    assert.equal(sales.length, 1);
  });

  it('several events for one processor refund, arriving together, refund the order once', async () => {
    const { reference } = await paidOrder(3, 1);
    const refund = { id: `re_race_${reference}`, amountMinor: 3000, currency: 'USD', status: 'succeeded' };
    const responses = await Promise.all(
      ['refund.created', 'charge.refunded', 'refund.updated', 'charge.refund.updated'].map((rawType, n) =>
        webhook({ id: `evt_refund_race_${reference}_${n}`, rawType, kind: 'refund', orderReference: reference, refund }),
      ),
    );
    assert.ok(responses.some((response) => response.status === 200));
    const after = await order(reference);
    assert.equal(Number(after.refundedTotal), 30, 'refunded once, not once per event');
    const rows = await strapi.documents('api::refund.refund').findMany({ filters: { providerRefundId: refund.id } });
    assert.equal(rows.length, 1);
  });

  it('many shoppers racing for the last three units: exactly three checkouts succeed', async () => {
    const p = await product({}, { stock: 3 });
    // Every shopper holds the SAME, already-valid cart and shipping choice, so
    // all twelve reach the reservation together. (Quoting inside the race
    // would let a late shopper be turned away earlier, for a different reason,
    // depending on timing.)
    const items = [{ sku: p.sku, quantity: 1 }];
    const quote = await api('POST', '/cart/quote', { items, country: 'US' });
    const shippingOptionId = quote.body.shippingOptions[0].id;
    const attempt = () =>
      api('POST', '/checkout', {
        items,
        email: 'buyer@example.test',
        address: ADDRESS,
        shippingOptionId,
        acceptTerms: true,
        successUrl: 'http://localhost:3000/checkout/success',
        cancelUrl: 'http://localhost:3000/checkout/cancelled',
      });
    const results = await Promise.all(Array.from({ length: 12 }, attempt));
    const won = results.filter((result) => result.status === 200);
    const lost = results.filter((result) => result.status !== 200);
    assert.equal(won.length, 3, JSON.stringify(results.map((result) => [result.status, result.body?.error?.code])));
    // Sold out under them, or the cart no longer matches what was shown:
    // either way a conflict, never a server error and never a fourth sale.
    assert.ok(
      lost.every((result) => result.status === 409 && ['out_of_stock', 'cart_changed'].includes(result.body?.error?.code)),
      JSON.stringify(lost.map((result) => [result.status, result.body?.error?.code])),
    );
    assert.deepEqual(await stockOf(p.sku), { onHand: 3, reserved: 3 });
    assert.equal(new Set(won.map((result) => result.body.reference)).size, 3, 'three distinct references');
  });

  it('a payment and an expiry racing for the same order leave one consistent outcome', async () => {
    const p = await product({}, { stock: 1 });
    const { body } = await checkout([{ sku: p.sku, quantity: 1 }]);
    await Promise.all([
      webhook({ id: `evt_r_paid_${body.reference}`, rawType: 'checkout.session.completed', kind: 'paid', orderReference: body.reference, amountMinor: 9000, currency: 'USD' }),
      webhook({ id: `evt_r_exp_${body.reference}`, rawType: 'checkout.session.expired', kind: 'expired', orderReference: body.reference }),
    ]);
    // The customer paid: whichever way round the two arrived, the order ends
    // paid (a late payment reinstates a cancelled order) and the unit is sold
    // exactly once.
    assert.equal((await order(body.reference)).status, 'paid');
    assert.deepEqual(await stockOf(p.sku), { onHand: 0, reserved: 0 });
  });

  it('a payment is never lost to an expiry that lands between its read and its claim', async () => {
    // The single race above passed or failed by timing. This forces the gap:
    // the expiry is delivered first on half the rounds and concurrently on the
    // rest, twenty times, and every order must end paid with its unit sold once.
    for (let round = 0; round < 20; round += 1) {
      const p = await product({}, { stock: 1 });
      const { body } = await checkout([{ sku: p.sku, quantity: 1 }]);
      const paid = () => webhook({ id: `evt_gap_paid_${body.reference}`, rawType: 'checkout.session.completed', kind: 'paid', orderReference: body.reference, amountMinor: 9000, currency: 'USD' });
      const expired = () => webhook({ id: `evt_gap_exp_${body.reference}`, rawType: 'checkout.session.expired', kind: 'expired', orderReference: body.reference });
      if (round % 2 === 0) await Promise.all([expired(), paid()]);
      else await Promise.all([paid(), expired()]);
      assert.equal((await order(body.reference)).status, 'paid', `round ${round}`);
      assert.deepEqual(await stockOf(p.sku), { onHand: 0, reserved: 0 }, `round ${round}`);
    }
  });

  it('every order state transition is enforced the same way on this database', async () => {
    const { o } = await paidOrder(2, 1);
    const move = (data) => asAdmin(strapi, () => strapi.documents('api::order.order').update({ documentId: o.documentId, data }));
    await assert.rejects(() => move({ status: 'delivered' }), /cannot go from/);
    await assert.rejects(() => move({ status: 'shipped' }), /cannot go from/);
    for (const status of ['processing', 'awaiting_supplier', 'manufacturing', 'ready_to_ship']) await move({ status });
    await assert.rejects(() => move({ status: 'shipped' }), /tracking number/);
    await move({ status: 'shipped', trackingNumber: 'T-1' });
    await assert.rejects(() => move({ status: 'processing' }), /cannot go from/);
    await move({ status: 'delivered' });
    await assert.rejects(() => move({ status: 'refunded' }), /Refund entry/);
    const events = await strapi.documents('api::order-event.order-event').findMany({ filters: { orderReference: o.reference, kind: 'status_changed' }, sort: ['createdAt:asc'] });
    assert.deepEqual(events.map((event) => event.toStatus), ['paid', 'processing', 'awaiting_supplier', 'manufacturing', 'ready_to_ship', 'shipped', 'delivered']);
  });
});

describe('security regressions', () => {
  const refundRow = (providerRefundId) => strapi.documents('api::refund.refund').findMany({ filters: { providerRefundId } });

  it('a refund whose webhook arrives before the admin request finishes is deducted once', async () => {
    const { o, reference, p } = await paidOrder(3, 2);
    const provider = lib('commerce/payments').paymentProvider();
    const original = provider.refund;
    let refundId;
    // The processor announces the refund while the admin request is still in flight.
    provider.refund = async (input) => {
      const result = await original.call(provider, input);
      refundId = result.refundId;
      const delivered = await webhook({ id: `evt_race_${reference}`, rawType: 'refund.created', kind: 'refund', orderReference: reference, refund: { id: refundId, amountMinor: input.amountMinor, currency: 'USD', status: 'succeeded' } });
      assert.equal(delivered.status, 200);
      return result;
    };
    let created;
    try {
      created = await asAdmin(strapi, () => strapi.documents('api::refund.refund').create({ data: { order: { connect: [o.documentId] }, amount: 150, reason: 'requested_by_customer', restock: true, note: 'race' } }));
    } finally {
      provider.refund = original;
    }
    const after = await order(reference);
    assert.equal(Number(after.refundedTotal), 150, 'the amount was taken off the order once, not twice');
    assert.equal(after.status, 'paid', 'a partial refund did not close the order');
    assert.equal(after.paymentStatus, 'partially_refunded');
    const rows = await refundRow(refundId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].documentId, created.documentId, 'the operator gets the one record that exists');
    assert.equal(rows[0].requestedBy, 'admin:owner@example.test');
    assert.equal(rows[0].restock, true);
    assert.deepEqual(await stockOf(p.sku), { onHand: 3, reserved: 0 }, 'the restock the operator asked for still happened, once');
    // And the remaining amount is still refundable, exactly.
    await assert.rejects(() => asAdmin(strapi, () => strapi.documents('api::refund.refund').create({ data: { order: { connect: [o.documentId] }, amount: 91 } })), /At most 90/);
  });

  it('the refund record and the order change together or not at all', async () => {
    const { o, reference } = await paidOrder(2, 1);
    const inventory = lib('commerce/inventory');
    const provider = lib('commerce/payments').paymentProvider();
    const original = provider.refund;
    // The processor accepts the refund, then the database write fails half-way.
    provider.refund = async (input) => ({ ...(await original.call(provider, input)), refundId: '' });
    const table = strapi.db.metadata.get('api::order.order').tableName;
    const realGet = strapi.db.getConnection.bind(strapi.db);
    let broke = false;
    strapi.db.getConnection = (name) => {
      if (name === table && !broke && new Error().stack.includes('applyRefundToOrder')) {
        broke = true;
        throw new Error('injected failure while updating the order');
      }
      return realGet(name);
    };
    try {
      await assert.rejects(() => asAdmin(strapi, () => strapi.documents('api::refund.refund').create({ data: { order: { connect: [o.documentId] }, amount: 30 } })), /injected failure/);
    } finally {
      strapi.db.getConnection = realGet;
      provider.refund = original;
    }
    assert.ok(broke, 'the failure was injected');
    const after = await order(reference);
    assert.equal(Number(after.refundedTotal ?? 0), 0);
    const rows = await strapi.documents('api::refund.refund').findMany({ filters: { order: { documentId: o.documentId } } });
    assert.equal(rows.length, 0, 'no refund row without its deduction');
    void inventory;
  });

  it('cancelling an unpaid web order by hand returns the units its checkout held', async () => {
    const p = await product({ price: 100 }, { stock: 4 });
    const { body } = await checkout([{ sku: p.sku, quantity: 3 }]);
    assert.deepEqual(await stockOf(p.sku), { onHand: 4, reserved: 3 });
    const o = await order(body.reference);
    await asAdmin(strapi, () => strapi.documents('api::order.order').update({ documentId: o.documentId, data: { status: 'cancelled', internalNotes: 'customer phoned' } }));
    const after = await order(body.reference);
    assert.equal(after.status, 'cancelled');
    assert.equal(after.internalNotes, 'customer phoned');
    assert.deepEqual(await stockOf(p.sku), { onHand: 4, reserved: 0 });
    // The sweeper finds nothing left to release, so it cannot release twice.
    await lib('commerce/checkout').cancelUnpaid(strapi, body.reference, 'again');
    assert.deepEqual(await stockOf(p.sku), { onHand: 4, reserved: 0 });
  });

  it('orders, refunds and ledgers cannot be cloned from the admin', async () => {
    const { o, reference } = await paidOrder(2, 1);
    await assert.rejects(() => asAdmin(strapi, () => strapi.documents('api::order.order').clone({ documentId: o.documentId, data: { reference: 'LF-FORGED01' } })), /cannot be duplicated/);
    const event = await strapi.documents('api::payment-event.payment-event').findFirst({ filters: { orderReference: reference } });
    await assert.rejects(() => asAdmin(strapi, () => strapi.documents('api::payment-event.payment-event').clone({ documentId: event.documentId, data: { eventId: 'evt_forged' } })), /written by the system/);
    const audit = await strapi.documents('api::audit-log.audit-log').findFirst({});
    await assert.rejects(() => asAdmin(strapi, () => strapi.documents('api::audit-log.audit-log').clone({ documentId: audit.documentId, data: {} })), /written by the system/);
    assert.equal(await strapi.documents('api::order.order').count({ filters: { reference: 'LF-FORGED01' } }), 0);
  });

  it('a review typed in by staff is never a verified purchase', async () => {
    const { reference, p } = await paidOrder(2, 1);
    const created = await asAdmin(strapi, () =>
      strapi.documents('api::review.review').create({ data: { productDocumentId: p.documentId, rating: 5, title: 'Staff entry', body: 'Entered by hand.', authorName: 'Staff', email: 'staff@example.test', verifiedPurchase: true, orderReference: reference, status: 'approved' } }),
    );
    const stored = await strapi.documents('api::review.review').findOne({ documentId: created.documentId });
    assert.equal(stored.verifiedPurchase, false);
    assert.ok(!stored.orderReference);
  });

  it('a payment event whose processing was interrupted is retried, not acknowledged', async () => {
    const p = await product({ price: 100 }, { stock: 2 });
    const { body } = await checkout([{ sku: p.sku, quantity: 1 }]);
    const paid = { id: `evt_stuck_${body.reference}`, rawType: 'checkout.session.completed', kind: 'paid', orderReference: body.reference, paymentIntentId: 'pi_stuck', amountMinor: 14000, currency: 'USD' };
    // The state a process killed mid-event leaves behind.
    await runAsSystem(() => strapi.documents('api::payment-event.payment-event').create({ data: { provider: 'mock', eventId: paid.id, eventType: paid.rawType, orderReference: body.reference, outcome: 'processing', livemode: false } }));

    assert.equal((await webhook(paid)).status, 409, 'a fresh attempt is still in flight: the processor is told to retry');
    assert.equal((await order(body.reference)).status, 'pending_payment');

    const table = strapi.db.metadata.get('api::payment-event.payment-event').tableName;
    await strapi.db.getConnection(table).where('event_id', paid.id).update({ updated_at: new Date(Date.now() - 5 * 60 * 1000) });
    assert.equal((await webhook(paid)).status, 200, 'a silent attempt is taken over');
    assert.equal((await order(body.reference)).status, 'paid');
    assert.deepEqual(await stockOf(p.sku), { onHand: 1, reserved: 0 });
    assert.equal((await webhook(paid)).status, 200);
    assert.deepEqual(await stockOf(p.sku), { onHand: 1, reserved: 0 }, 'and only once');
  });

  it('a payment event that failed or never finished is reported to staff, once', async () => {
    const checkoutLib = lib('commerce/checkout');
    const email = lib('email/providers');
    const table = strapi.db.metadata.get('api::payment-event.payment-event').tableName;
    const old = new Date(Date.now() - 30 * 60 * 1000);
    for (const [eventId, outcome] of [['evt_watch_failed', 'failed'], ['evt_watch_stuck', 'processing'], ['evt_watch_fresh', 'processing'], ['evt_watch_done', 'processed']]) {
      await runAsSystem(() => strapi.documents('api::payment-event.payment-event').create({ data: { provider: 'mock', eventId, eventType: 'checkout.session.completed', orderReference: 'LF-WATCH001', outcome, livemode: false } }));
      if (eventId !== 'evt_watch_fresh') await strapi.db.getConnection(table).where('event_id', eventId).update({ updated_at: old });
    }
    const saved = { ...process.env };
    Object.assign(process.env, { EMAIL_PROVIDER: 'memory', EMAIL_FROM: 'orders@shop.example', EMAIL_ADMIN_TO: 'owner@shop.example' });
    try {
      email.memoryOutbox.length = 0;
      const outstanding = await checkoutLib.reportUnresolvedPaymentEvents(strapi);
      assert.ok(outstanding >= 2);
      const alerts = () => email.memoryOutbox.filter((message) => message.to === 'owner@shop.example' && /LF-WATCH001/.test(JSON.stringify(message)));
      assert.equal(alerts().length, 2, 'the failed and the stuck event, not the fresh or the finished one');
      await checkoutLib.reportUnresolvedPaymentEvents(strapi);
      assert.equal(alerts().length, 2, 'each event is reported once');
    } finally {
      for (const key of ['EMAIL_PROVIDER', 'EMAIL_FROM', 'EMAIL_ADMIN_TO']) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      await strapi.db.getConnection(table).whereIn('event_id', ['evt_watch_failed', 'evt_watch_stuck', 'evt_watch_fresh', 'evt_watch_done']).del();
    }
  });

  it('email guesses are capped per order even when a token is sent alongside', async () => {
    const { reference } = await paidOrder(2, 1);
    const statuses = [];
    for (let attempt = 0; attempt < 14; attempt++) {
      statuses.push((await api('POST', '/orders/lookup', { reference, token: 'not-the-token', email: `guess${attempt}@example.test` }, { 'x-store-client-ip': `203.0.113.${attempt + 1}` })).status);
    }
    assert.ok(statuses.includes(429), JSON.stringify(statuses));
    assert.ok(!statuses.includes(200));
  });

  it('nobody can register a customer account: the plugin switch is closed at boot', async () => {
    const advanced = await strapi.store({ type: 'plugin', name: 'users-permissions', key: 'advanced' }).get();
    assert.equal(advanced.allow_register, false);
    const response = await fetch(`${new URL(ctx.base).origin}/api/auth/local/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'x', email: 'x@example.test', password: 'Passw0rdPassw0rd' }) });
    assert.ok(response.status >= 400, String(response.status));
    assert.equal(await strapi.db.query('plugin::users-permissions.user').count(), 0);
  });

  it('changes to settings, shipping rates, reviews and administrators are audited', async () => {
    const count = (action) => strapi.documents('api::audit-log.audit-log').count({ filters: { action } });
    const settings = await strapi.documents('api::store-setting.store-setting').findFirst({});
    const before = await count('settings.update');
    await asAdmin(strapi, () => strapi.documents('api::store-setting.store-setting').update({ documentId: settings.documentId, data: { checkoutEnabled: false } }));
    await asAdmin(strapi, () => strapi.documents('api::store-setting.store-setting').update({ documentId: settings.documentId, data: { checkoutEnabled: true } }));
    assert.equal((await count('settings.update')) - before, 2);
    const entry = await strapi.documents('api::audit-log.audit-log').findFirst({ filters: { action: 'settings.update' }, sort: ['createdAt:desc'] });
    assert.equal(entry.actor, 'admin:owner@example.test');
    assert.deepEqual(entry.data.checkoutEnabled, { from: false, to: true });

    const role = await strapi.service('admin::role').getSuperAdmin();
    // One administrator must always remain, so a keeper is created first.
    await strapi.service('admin::user').create({ email: 'keeper-admin@example.test', firstname: 'Keeper', lastname: 'Admin', password: 'Abcdefghijk12', isActive: true, roles: [role.id] });
    const adminsBefore = await count('admin.user.created');
    const user = await strapi.service('admin::user').create({ email: 'second-admin@example.test', firstname: 'Second', lastname: 'Admin', password: 'Abcdefghijk12', isActive: true, roles: [role.id] });
    assert.equal((await count('admin.user.created')) - adminsBefore, 1);
    const created = await strapi.documents('api::audit-log.audit-log').findFirst({ filters: { action: 'admin.user.created' }, sort: ['createdAt:desc'] });
    assert.match(created.summary, /s\*\*\*@example\.test/);
    assert.ok(!JSON.stringify(created).includes('Abcdefghijk12'));
    await strapi.service('admin::user').deleteById(user.id);
    assert.ok((await count('admin.user.deleted')) >= 1);
  });

  it('a TikTok authorization link cannot replace a connected shop', async () => {
    const tiktok = lib('tiktok');
    const connection = lib('tiktok/connection');
    const config = lib('tiktok/config');
    const saved = { ...process.env };
    Object.assign(process.env, { TIKTOK_SHOP_APP_KEY: 'key', TIKTOK_SHOP_APP_SECRET: 'secret-secret-secret', TIKTOK_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'), PUBLIC_URL: 'https://cms.example' });
    try {
      assert.ok(config.readTikTokConfig(), 'TikTok is configured for this test');
      await connection.getConnection(strapi);
      await connection.updateConnection(strapi, { status: 'connected', accessTokenEnc: 'x', refreshTokenEnc: 'y', shopName: 'Real Shop' });
      const state = lib('tiktok/oauth').createAuthState(config.readTikTokConfig());
      const result = await tiktok.tikTokOps.completeAuthorization(strapi, { code: 'attacker-code', state });
      assert.equal(result.ok, false);
      assert.match(result.message, /already connected/);
      assert.equal((await connection.getConnection(strapi)).shopName, 'Real Shop');
    } finally {
      await connection.updateConnection(strapi, { status: 'awaiting_authorization', accessTokenEnc: null, refreshTokenEnc: null, shopName: null });
      for (const key of ['TIKTOK_SHOP_APP_KEY', 'TIKTOK_SHOP_APP_SECRET', 'TIKTOK_TOKEN_ENCRYPTION_KEY', 'PUBLIC_URL']) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  });
});
