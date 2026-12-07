/**
 * Pure-function tests for the production-hardening rules: no Strapi, no
 * database, no network. The behaviour these rules produce end to end is in
 * commerce.e2e.test.js.
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const lib = (name) => require(path.join(__dirname, '..', 'dist', 'src', ...name.split('/')));

describe('storefront origin', () => {
  const { storefrontOrigin, checkoutConfigIssue } = lib('commerce/config');
  const live = { STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' };

  it('accepts a bare https origin, with or without a trailing slash', () => {
    assert.equal(storefrontOrigin({ STOREFRONT_ORIGIN: 'https://shop.example' }), 'https://shop.example');
    assert.equal(storefrontOrigin({ STOREFRONT_ORIGIN: ' https://shop.example/ ' }), 'https://shop.example');
  });

  it('refuses everything else', () => {
    for (const value of [undefined, '', 'shop.example', 'https://shop.example/path', 'https://user:pw@shop.example', 'http://shop.example', 'ftp://shop.example', 'https://shop.example?x=1', 'javascript:alert(1)']) {
      assert.equal(storefrontOrigin({ STOREFRONT_ORIGIN: value }), undefined, String(value));
    }
  });

  it('allows http://localhost in development only', () => {
    assert.equal(storefrontOrigin({ STOREFRONT_ORIGIN: 'http://localhost:3000' }), 'http://localhost:3000');
    assert.equal(storefrontOrigin({ NODE_ENV: 'production', STOREFRONT_ORIGIN: 'http://localhost:3000' }), undefined);
  });

  it('closes checkout when payments are configured but the origin is not', () => {
    assert.match(checkoutConfigIssue({ NODE_ENV: 'production', ...live }), /STOREFRONT_ORIGIN/);
    assert.match(checkoutConfigIssue({ NODE_ENV: 'production', ...live, STOREFRONT_ORIGIN: 'https://shop.example/x' }), /STOREFRONT_ORIGIN/);
    assert.equal(checkoutConfigIssue({ NODE_ENV: 'production', ...live, STOREFRONT_ORIGIN: 'https://shop.example' }), undefined);
  });

  it('reports the payment problem first when there are no credentials', () => {
    assert.match(checkoutConfigIssue({ STOREFRONT_ORIGIN: 'https://shop.example' }), /No payment credentials/);
  });
});

describe('payment environment isolation', () => {
  const { paymentModeFromEnv } = lib('commerce/config');
  const { startupReport } = lib('commerce/startup');

  it('a live key is live, a test key is test, and a restricted key keeps its mode', () => {
    assert.equal(paymentModeFromEnv({ STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_WEBHOOK_SECRET: 'w' }).testMode, false);
    assert.equal(paymentModeFromEnv({ STRIPE_SECRET_KEY: 'rk_live_x', STRIPE_WEBHOOK_SECRET: 'w' }).testMode, false);
    assert.equal(paymentModeFromEnv({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'w' }).testMode, true);
    assert.equal(paymentModeFromEnv({ STRIPE_SECRET_KEY: 'rk_test_x', STRIPE_WEBHOOK_SECRET: 'w' }).testMode, true);
  });

  it('the mock provider and a bare test key are refused in production', () => {
    assert.equal(paymentModeFromEnv({ NODE_ENV: 'production', PAYMENT_PROVIDER: 'mock' }).kind, 'disabled');
    assert.equal(paymentModeFromEnv({ NODE_ENV: 'production', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'w' }).kind, 'disabled');
  });

  it('the staging override works under its new name and its old one', () => {
    const base = { NODE_ENV: 'production', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'w' };
    assert.equal(paymentModeFromEnv({ ...base, STORE_ALLOW_TEST_PAYMENTS: 'true' }).kind, 'stripe');
    assert.equal(paymentModeFromEnv({ ...base, KANJO_ALLOW_TEST_PAYMENTS: 'true' }).kind, 'stripe');
    assert.equal(paymentModeFromEnv({ ...base, STORE_ALLOW_TEST_PAYMENTS: 'false', KANJO_ALLOW_TEST_PAYMENTS: 'true' }).kind, 'disabled', 'the new name wins');
  });

  it('the boot report warns about test keys in production and never prints a secret', () => {
    const env = { NODE_ENV: 'production', STRIPE_SECRET_KEY: 'sk_test_SECRETVALUE', STRIPE_WEBHOOK_SECRET: 'whsec_SECRETVALUE', STORE_ALLOW_TEST_PAYMENTS: 'true', STOREFRONT_API_TOKEN: 'T'.repeat(40), EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 're_SECRETVALUE_0123456789', EMAIL_FROM: 'orders@shop.example' };
    const report = startupReport(env);
    assert.equal(report.warnings.filter((warning) => /TEST keys/.test(warning)).length, 1);
    assert.equal(report.warnings.filter((warning) => /lost when the container is replaced/.test(warning)).length, 1, 'local media is called out in production');
    assert.equal(report.errors.length, 1, 'no storefront origin');
    const r2 = { R2_BUCKET_NAME: 'store-media', R2_ACCOUNT_ID: 'a'.repeat(32), R2_ACCESS_KEY_ID: 'key', R2_SECRET_ACCESS_KEY: 'R2_SECRETVALUE', R2_PUBLIC_BASE_URL: 'https://media.shop.example' };
    const withBucket = startupReport({ ...env, ...r2 });
    assert.match(withBucket.summary, /media: bucket store-media/);
    assert.equal(withBucket.warnings.length, 1);
    assert.ok(!JSON.stringify(withBucket).includes('SECRETVALUE'));
    assert.ok(!JSON.stringify(report).includes('SECRETVALUE'));
    assert.ok(!JSON.stringify(report).includes('TTTT'));
  });
});

describe('order references', () => {
  const { orderReferencePrefix, newOrderReference, orderLinkToken, provesOrderOwnership, sha256 } = lib('commerce/util');

  it('defaults to LF and accepts a sane override', () => {
    assert.equal(orderReferencePrefix({}), 'LF');
    assert.equal(orderReferencePrefix({ ORDER_REFERENCE_PREFIX: ' lfp ' }), 'LFP');
    for (const bad of ['L', 'TOOLONGPREFIX', 'L-F', 'L F', '<x>']) assert.equal(orderReferencePrefix({ ORDER_REFERENCE_PREFIX: bad }), 'LF', bad);
    assert.match(newOrderReference('LFP'), /^LFP-[0-9A-Z]{8}$/);
  });

  it('a link token proves one order and no other', () => {
    process.env.APP_KEYS = process.env.APP_KEYS || 'unit-test-app-keys-0123456789';
    const a = { reference: 'LF-AAAAAAAA', accessTokenHash: sha256('token-a') };
    const b = { reference: 'LF-BBBBBBBB', accessTokenHash: sha256('token-b') };
    const linkA = orderLinkToken(a);
    assert.ok(linkA && linkA.length >= 40);
    assert.equal(provesOrderOwnership(a, linkA), true);
    assert.equal(provesOrderOwnership(a, 'token-a'), true, 'the checkout token still works');
    assert.equal(provesOrderOwnership(b, linkA), false);
    assert.equal(provesOrderOwnership(a, 'token-b'), false);
    assert.equal(provesOrderOwnership(a, ''), false);
    assert.equal(provesOrderOwnership(a, undefined), false);
    assert.equal(provesOrderOwnership({ reference: 'LF-AAAAAAAA' }, linkA), false, 'an order with no token hash proves nothing');
    assert.notEqual(orderLinkToken({ ...a, reference: 'KJ-AAAAAAAA' }), linkA, 'bound to the reference');
  });
});

describe('fulfillment role verification', () => {
  const { unsafePermissions, missingPermissions, FULFILLMENT_PERMISSIONS } = lib('commerce/roles');
  const CM = 'plugin::content-manager.explorer';
  const stored = () => FULFILLMENT_PERMISSIONS.map((p) => ({ action: p.action, subject: p.subject, properties: p.properties ? { fields: [...p.properties.fields] } : {}, conditions: [] }));

  it('the definition is safe against itself', () => {
    assert.deepEqual(unsafePermissions(FULFILLMENT_PERMISSIONS, stored()), []);
    assert.deepEqual(missingPermissions(FULFILLMENT_PERMISSIONS, stored()), []);
  });

  it('flags an extra content type, an extra action, an extra field and a lost field list', () => {
    assert.match(unsafePermissions(FULFILLMENT_PERMISSIONS, [...stored(), { action: `${CM}.read`, subject: 'api::refund.refund' }])[0], /unexpected permission/);
    assert.match(unsafePermissions(FULFILLMENT_PERMISSIONS, [...stored(), { action: `${CM}.delete`, subject: 'api::order.order' }])[0], /unexpected permission/);

    const extraField = stored();
    extraField.find((p) => p.subject === 'api::order.order' && p.action === `${CM}.read`).properties.fields.push('email');
    assert.match(unsafePermissions(FULFILLMENT_PERMISSIONS, extraField)[0], /extra fields: email/);

    const unrestricted = stored();
    unrestricted.find((p) => p.subject === 'api::product.product' && p.action === `${CM}.read`).properties = {};
    assert.match(unsafePermissions(FULFILLMENT_PERMISSIONS, unrestricted)[0], /not restricted to a field list/);
  });

  it('judges nested component fields by their parent, and treats a missing permission as safe', () => {
    const nested = stored();
    nested.find((p) => p.subject === 'api::order.order' && p.action === `${CM}.read`).properties.fields.push('shippingAddress.city', 'items.sku');
    assert.deepEqual(unsafePermissions(FULFILLMENT_PERMISSIONS, nested), []);
    const fewer = stored().slice(1);
    assert.deepEqual(unsafePermissions(FULFILLMENT_PERMISSIONS, fewer), []);
    assert.equal(missingPermissions(FULFILLMENT_PERMISSIONS, fewer).length, 1);
  });
});

describe('email configuration', () => {
  const { emailConfigFromEnv, addressOf } = lib('email/config');
  const ok = { EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 're_0123456789abcdef', EMAIL_FROM: 'LAPFIRE Parts <orders@shop.example>' };

  it('is off unless provider, key and sender are all valid', () => {
    assert.equal(emailConfigFromEnv({}).enabled, false);
    assert.match(emailConfigFromEnv({ ...ok, EMAIL_API_KEY: '' }).reason, /EMAIL_API_KEY/);
    assert.match(emailConfigFromEnv({ ...ok, EMAIL_FROM: 'not-an-address' }).reason, /EMAIL_FROM/);
    assert.match(emailConfigFromEnv({ ...ok, EMAIL_PROVIDER: 'sendgrid' }).reason, /unknown/);
    assert.match(emailConfigFromEnv({ ...ok, EMAIL_REPLY_TO: 'nope' }).reason, /EMAIL_REPLY_TO/);
    assert.equal(emailConfigFromEnv(ok).enabled, true);
    assert.equal(emailConfigFromEnv({ ...ok, EMAIL_PROVIDER: 'Postmark' }).provider, 'postmark');
  });

  it('the memory provider cannot run in production', () => {
    assert.equal(emailConfigFromEnv({ EMAIL_PROVIDER: 'memory', EMAIL_FROM: 'a@b.co' }).enabled, true);
    assert.equal(emailConfigFromEnv({ NODE_ENV: 'production', EMAIL_PROVIDER: 'memory', EMAIL_FROM: 'a@b.co' }).enabled, false);
  });

  it('parses the alert recipients and drops the invalid ones', () => {
    assert.deepEqual(emailConfigFromEnv({ ...ok, EMAIL_ADMIN_TO: 'Ops@shop.example, nope, second@shop.example' }).adminTo, ['ops@shop.example', 'second@shop.example']);
    assert.deepEqual(emailConfigFromEnv(ok).adminTo, []);
  });

  it('refuses header injection in an address', () => {
    assert.equal(addressOf('a@b.co\r\nBcc: x@y.co'), undefined);
    assert.equal(addressOf('Name <a@b.co>'), 'a@b.co');
  });
});

describe('email providers', () => {
  const { createResendProvider, createPostmarkProvider } = lib('email/providers');
  const config = { enabled: true, provider: 'resend', apiKey: 'key_0123456789abcdef', from: 'Store <orders@shop.example>', replyTo: 'help@shop.example', adminTo: [] };
  const message = { to: 'buyer@example.test', subject: 'S', text: 'T', html: '<p>H</p>', idempotencyKey: 'order_confirmation:LF-1' };
  const stub = (status, body) => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
    };
    return { calls, fetchImpl };
  };

  it('Resend: one authenticated request, idempotency key forwarded', async () => {
    const { calls, fetchImpl } = stub(200, { id: 'msg_1' });
    const result = await createResendProvider(config, fetchImpl).send(message);
    assert.deepEqual(result, { ok: true, messageId: 'msg_1' });
    assert.equal(calls[0].url, 'https://api.resend.com/emails');
    assert.equal(calls[0].init.headers.authorization, 'Bearer key_0123456789abcdef');
    assert.equal(calls[0].init.headers['idempotency-key'], 'order_confirmation:LF-1');
    const sent = JSON.parse(calls[0].init.body);
    assert.deepEqual([sent.from, sent.to, sent.reply_to], ['Store <orders@shop.example>', ['buyer@example.test'], 'help@shop.example']);
  });

  it('Postmark: token header and field names', async () => {
    const { calls, fetchImpl } = stub(200, { MessageID: 'pm_1' });
    const result = await createPostmarkProvider({ ...config, provider: 'postmark' }, fetchImpl).send(message);
    assert.deepEqual(result, { ok: true, messageId: 'pm_1' });
    assert.equal(calls[0].init.headers['x-postmark-server-token'], 'key_0123456789abcdef');
    assert.equal(JSON.parse(calls[0].init.body).To, 'buyer@example.test');
  });

  it('classifies failures: 4xx is final, 429/5xx and network errors are retried', async () => {
    const send = async (status) => createResendProvider(config, stub(status, { message: 'x' }).fetchImpl).send(message);
    assert.equal((await send(422)).retryable, false);
    assert.equal((await send(401)).retryable, false);
    assert.equal((await send(429)).retryable, true);
    assert.equal((await send(503)).retryable, true);
    const thrown = await createResendProvider(config, async () => { throw new Error('ECONNRESET'); }).send(message);
    assert.deepEqual([thrown.ok, thrown.retryable], [false, true]);
  });

  it('never puts the API key in an error', async () => {
    const result = await createResendProvider(config, stub(500, { error: 'boom' }).fetchImpl).send(message);
    assert.ok(!result.error.includes('key_0123456789abcdef'));
  });
});

describe('email templates', () => {
  const t = lib('email/templates');
  const brand = { name: 'LAPFIRE Parts', storefrontOrigin: 'https://shop.example', supportEmail: 'help@shop.example' };
  const order = {
    reference: 'LF-7F3K9Q2M',
    currency: 'USD',
    items: [{ productName: 'Shift <b>Knob</b>', variantLabel: 'Red', sku: 'SK-1', quantity: 2, unitPrice: 50, lineTotal: 100 }],
    subtotal: 100, shippingTotal: 40, total: 140, refundedTotal: 30,
    shippingAddress: { name: 'A <script>alert(1)</script>', line1: '1 Test Street', city: 'Testville', postalCode: '12345', country: 'US' },
    shippingCarrier: 'dhl', shippingService: 'Express', incoterm: 'DAP', trackingNumber: 'TH1', trackingUrl: 'https://track.example/TH1',
  };

  it('escapes everything that came from a person', () => {
    const mail = t.orderConfirmation(brand, order, { paid: true, orderUrl: 'https://shop.example/orders/LF-7F3K9Q2M?t=abc' });
    assert.ok(!mail.html.includes('<script>'));
    assert.ok(!mail.html.includes('<b>Knob</b>'));
    assert.ok(mail.html.includes('&lt;script&gt;'));
    assert.ok(mail.text.includes('Shift <b>Knob</b>'), 'plain text is plain text');
  });

  it('states the facts: lines, totals, address, customs terms, order link', () => {
    const mail = t.orderConfirmation(brand, order, { paid: true, orderUrl: 'https://shop.example/orders/LF-7F3K9Q2M?t=abc' });
    assert.equal(mail.subject, 'Order confirmed — LAPFIRE Parts LF-7F3K9Q2M');
    for (const expected of ['2 × Shift', 'USD 100.00', 'USD 140.00', '1 Test Street', 'DAP', 'not included', 'https://shop.example/orders/LF-7F3K9Q2M?t=abc', 'help@shop.example']) {
      assert.ok(mail.text.includes(expected), expected);
    }
    assert.ok(!/guarantee|will arrive|delivery date/i.test(mail.text), 'promises nothing it cannot know');
  });

  it('marks test orders, and a pending payment is not called confirmed', () => {
    assert.match(t.orderConfirmation(brand, { ...order, isTest: true }, { paid: true }).subject, /^\[TEST\] /);
    const pending = t.orderConfirmation(brand, order, { paid: false });
    assert.match(pending.subject, /awaiting payment/);
    assert.ok(!/received your payment/.test(pending.text));
  });

  it('shipping: carrier, tracking, and only an https tracking link', () => {
    const mail = t.shippingNotification(brand, order, {});
    for (const expected of ['DHL', 'TH1', 'https://track.example/TH1']) assert.ok(mail.text.includes(expected), expected);
    const unsafe = t.shippingNotification(brand, { ...order, trackingUrl: 'javascript:alert(1)' }, {});
    assert.ok(!unsafe.text.includes('javascript:') && !unsafe.html.includes('javascript:'));
    const untracked = t.shippingNotification(brand, { ...order, trackingNumber: null, trackingUrl: null }, {});
    assert.ok(untracked.text.includes('no tracking number'));
  });

  it('refund: this amount and the running total', () => {
    const mail = t.refundConfirmation(brand, order, { amount: 30, full: false });
    assert.match(mail.subject, /A refund has been issued/);
    assert.ok(mail.text.includes('USD 30.00') && mail.text.includes('of USD 140.00'));
    assert.match(t.refundConfirmation(brand, order, { amount: 140, full: true }).subject, /has been refunded/);
  });

  it('a subject cannot be split into extra headers', () => {
    const mail = t.adminAlert(brand, { kind: 'payment.amount_mismatch', orderReference: 'LF-1\r\nBcc: x@y.co', message: 'm' });
    assert.ok(!/[\r\n]/.test(mail.subject));
  });

  it('nothing in any template names another brand', () => {
    const all = [
      t.orderConfirmation(brand, order, { paid: true }), t.paymentConfirmation(brand, order, {}), t.shippingNotification(brand, order, {}),
      t.refundConfirmation(brand, order, { amount: 1, full: false }), t.adminAlert(brand, { kind: 'x', message: 'm' }),
    ];
    for (const mail of all) assert.ok(!/kanjo/i.test(mail.subject + mail.text + mail.html));
  });
});

describe('TikTok public URLs', () => {
  const { tikTokPublicUrls, TIKTOK_CALLBACK_PATH, TIKTOK_WEBHOOK_PATH } = lib('tiktok/config');

  it('carry no brand and come from configuration', () => {
    assert.ok(!/kanjo/i.test(TIKTOK_CALLBACK_PATH + TIKTOK_WEBHOOK_PATH));
    assert.deepEqual(tikTokPublicUrls({ PUBLIC_URL: 'https://cms.shop.example/' }), {
      callbackUrl: 'https://cms.shop.example/api/integrations/tiktok/oauth/callback',
      webhookUrl: 'https://cms.shop.example/api/integrations/tiktok/webhook',
    });
    assert.equal(tikTokPublicUrls({ PUBLIC_URL: 'https://cms.a.example', TIKTOK_CALLBACK_BASE_URL: 'https://hooks.b.example' }).webhookUrl, 'https://hooks.b.example/api/integrations/tiktok/webhook');
  });

  it('are null without a public https address', () => {
    assert.deepEqual(tikTokPublicUrls({}), { callbackUrl: null, webhookUrl: null });
    assert.deepEqual(tikTokPublicUrls({ PUBLIC_URL: 'http://localhost:1337' }), { callbackUrl: null, webhookUrl: null });
  });
});

describe('store name', () => {
  const { storeName } = lib('commerce/config');
  it('is LAPFIRE Parts unless configured otherwise', () => {
    assert.equal(storeName({}), 'LAPFIRE Parts');
    assert.equal(storeName({ STORE_NAME: ' Another Name ' }), 'Another Name');
  });
});

describe('first administrator', () => {
  const { adminBootstrapFromEnv, openAdminRegistrationAllowed } = lib('commerce/operations');

  it('open self-registration is a development convenience only', () => {
    assert.equal(openAdminRegistrationAllowed({ NODE_ENV: 'production' }), false);
    assert.equal(openAdminRegistrationAllowed({ NODE_ENV: 'development' }), true);
    assert.equal(openAdminRegistrationAllowed({}), true);
  });

  it('creates an account only from a complete, strong pair', () => {
    assert.deepEqual(adminBootstrapFromEnv({}), { kind: 'none' });
    assert.equal(adminBootstrapFromEnv({ ADMIN_BOOTSTRAP_EMAIL: 'owner@shop.example' }).kind, 'invalid');
    assert.equal(adminBootstrapFromEnv({ ADMIN_BOOTSTRAP_PASSWORD: 'Abcdefghijk12' }).kind, 'invalid');
    assert.equal(adminBootstrapFromEnv({ ADMIN_BOOTSTRAP_EMAIL: 'not-an-email', ADMIN_BOOTSTRAP_PASSWORD: 'Abcdefghijk12' }).kind, 'invalid');
    for (const weak of ['Short1Aa', 'alllowercase123', 'ALLUPPERCASE123', 'NoDigitsInThisOne']) {
      assert.equal(adminBootstrapFromEnv({ ADMIN_BOOTSTRAP_EMAIL: 'owner@shop.example', ADMIN_BOOTSTRAP_PASSWORD: weak }).kind, 'invalid', weak);
    }
    assert.deepEqual(
      adminBootstrapFromEnv({ ADMIN_BOOTSTRAP_EMAIL: ' Owner@Shop.Example ', ADMIN_BOOTSTRAP_PASSWORD: 'Abcdefghijk12' }),
      { kind: 'create', email: 'owner@shop.example', password: 'Abcdefghijk12' },
    );
  });

  it('never puts the password in its refusal', () => {
    const result = adminBootstrapFromEnv({ ADMIN_BOOTSTRAP_EMAIL: 'owner@shop.example', ADMIN_BOOTSTRAP_PASSWORD: 'weaksecret' });
    assert.equal(result.kind, 'invalid');
    assert.ok(!result.reason.includes('weaksecret'));
  });
});

describe('cache refresh through deployment protection', () => {
  const { revalidateTarget } = lib('commerce/config');
  const base = { STOREFRONT_REVALIDATE_URL: 'https://shop.example/api/store/revalidate', STOREFRONT_REVALIDATE_SECRET: 's' };

  it('sends a bypass only when one is configured', () => {
    assert.deepEqual(revalidateTarget(base), { url: base.STOREFRONT_REVALIDATE_URL, secret: 's' });
    assert.equal(revalidateTarget({ ...base, STOREFRONT_PROTECTION_BYPASS: ' token ' }).bypass, 'token');
  });
});

describe('first-admin registration cannot be reached by another spelling', () => {
  const { isFirstAdminRegistration, normalisedPath, maskEmail } = lib('commerce/operations');

  it('matches the route however it is cased or slashed, as the router does', () => {
    for (const path of ['/admin/register-admin', '/admin/Register-Admin', '/ADMIN/REGISTER-ADMIN/', '/admin/register-admin//', '/dashboard/admin/register-admin']) {
      assert.equal(isFirstAdminRegistration('POST', path), true, path);
      assert.equal(isFirstAdminRegistration('post', path), true, path);
    }
    assert.equal(isFirstAdminRegistration('GET', '/admin/register-admin'), false);
    assert.equal(isFirstAdminRegistration('POST', '/admin/login'), false);
    assert.equal(normalisedPath('/_READY/'), '/_ready');
  });

  it('logs enough of an address to recognise it, not to harvest it', () => {
    assert.equal(maskEmail('owner@shop.example'), 'o***@shop.example');
  });
});

describe('media storage configuration', () => {
  const { mediaConfigFromEnv } = lib('commerce/config');
  const full = { R2_BUCKET_NAME: 'store-media', R2_ACCOUNT_ID: 'a'.repeat(32), R2_ACCESS_KEY_ID: 'key', R2_SECRET_ACCESS_KEY: 'secret', R2_PUBLIC_BASE_URL: 'https://media.shop.example/' };

  it('is local disk only when nothing is configured', () => {
    assert.deepEqual(mediaConfigFromEnv({}), { kind: 'local' });
    assert.equal(mediaConfigFromEnv(full).kind, 'r2');
    assert.equal(mediaConfigFromEnv(full).baseUrl, 'https://media.shop.example');
  });

  it('refuses a partly configured bucket instead of falling back to local disk', () => {
    for (const name of Object.keys(full)) {
      const partial = { ...full, [name]: '' };
      const result = mediaConfigFromEnv(partial);
      assert.equal(result.kind, 'invalid', name);
      assert.match(result.reason, new RegExp(name));
      assert.ok(!result.reason.includes('secret'));
    }
    assert.equal(mediaConfigFromEnv({ ...full, R2_PUBLIC_BASE_URL: 'http://media.shop.example' }).kind, 'invalid');
    assert.equal(mediaConfigFromEnv({ ...full, R2_ACCOUNT_ID: 'not-an-account' }).kind, 'invalid');
  });
});

describe('database certificate authority', () => {
  const { databaseCaFromEnv } = lib('commerce/config');
  const PEM = '-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----\n';
  const never = () => {
    throw new Error('no file');
  };

  it('is absent unless supplied: verification is never switched off as a side effect', () => {
    assert.equal(databaseCaFromEnv({}, never), undefined);
  });

  it('accepts a file, a PEM with escaped newlines, and base64', () => {
    assert.equal(databaseCaFromEnv({ DATABASE_SSL_CA_FILE: '/ca.crt' }, () => PEM), PEM);
    assert.equal(databaseCaFromEnv({ DATABASE_SSL_CA: PEM.replace(/\n/g, '\\n') }, never), PEM);
    assert.equal(databaseCaFromEnv({ DATABASE_SSL_CA: Buffer.from(PEM).toString('base64') }, never), PEM);
  });

  it('refuses an unreadable file or something that is not a certificate, rather than connecting unverified', () => {
    assert.throws(() => databaseCaFromEnv({ DATABASE_SSL_CA_FILE: '/missing.crt' }, never), /cannot be read/);
    assert.throws(() => databaseCaFromEnv({ DATABASE_SSL_CA: 'bm90IGEgY2VydA==' }, never), /not a PEM certificate/);
  });
});

describe('fulfillment role field coverage', () => {
  const { unsafePermissions, FULFILLMENT_PERMISSIONS } = lib('commerce/roles');
  const READ = 'plugin::content-manager.explorer.read';
  const stored = (subject, fields) => [{ action: READ, subject, properties: { fields } }];

  it('a granted child does not grant its parent or its siblings', () => {
    assert.deepEqual(unsafePermissions(FULFILLMENT_PERMISSIONS, stored('api::order.order', ['reference', 'items.sku', 'shippingAddress.city'])), []);
    assert.match(unsafePermissions(FULFILLMENT_PERMISSIONS, stored('api::order.order', ['items']))[0], /extra fields: items/);
    assert.match(unsafePermissions(FULFILLMENT_PERMISSIONS, stored('api::order.order', ['items.unitCostEstimate']))[0], /unitCostEstimate/);
    assert.match(unsafePermissions(FULFILLMENT_PERMISSIONS, stored('api::order.order', ['email']))[0], /email/);
  });

  it('order history is readable without payment identifiers or other staff addresses', () => {
    assert.deepEqual(unsafePermissions(FULFILLMENT_PERMISSIONS, stored('api::order-event.order-event', ['kind', 'message'])), []);
    for (const hidden of ['data', 'actor']) {
      assert.match(unsafePermissions(FULFILLMENT_PERMISSIONS, stored('api::order-event.order-event', [hidden]))[0], new RegExp(hidden));
    }
    const orderRead = FULFILLMENT_PERMISSIONS.find((permission) => permission.subject === 'api::order.order' && permission.action === READ);
    assert.ok(!orderRead.properties.fields.includes('items'));
    assert.ok(!orderRead.properties.fields.includes('items.unitCostEstimate'));
  });
});
