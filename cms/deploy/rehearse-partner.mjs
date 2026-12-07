/**
 * Part of rehearse-container.sh: what the Fulfillment Partner can and cannot
 * reach over HTTP, on the production build.
 *
 * The owner invites a partner exactly as in the admin panel; the partner
 * completes registration and gets a session; then every sensitive area is
 * requested with that session. Field-level rules are covered by the test
 * suites; this proves the role boundary on the real admin API.
 *
 *   CMS_URL=… ADMIN_EMAIL=… ADMIN_PASSWORD=… node rehearse-partner.mjs
 */
const base = process.env.CMS_URL
const call = async (method, path, token, body) => {
  const response = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let json = null
  try {
    json = await response.json()
  } catch {
    // Not every answer has a body.
  }
  return { status: response.status, json }
}
let failed = false
const expect = (label, want, got) => {
  const ok = Array.isArray(want) ? want.includes(got) : want === got
  console.log(`   ${ok ? 'ok ' : 'FAIL'}  ${label} (${got})`)
  if (!ok) failed = true
}

const owner = (await call('POST', '/admin/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD })).json?.data?.token
if (!owner) throw new Error('the owner could not sign in')

const roles = (await call('GET', '/admin/roles', owner)).json?.data ?? []
const partnerRole = roles.find((role) => role.code === 'kanjo-fulfillment-partner')
if (!partnerRole) throw new Error('the Fulfillment Partner role does not exist')

const invited = await call('POST', '/admin/users', owner, { email: 'partner@staging.invalid', firstname: 'Fulfillment', lastname: 'Partner', roles: [partnerRole.id] })
expect('owner invites a partner', 201, invited.status)
const registrationToken = invited.json?.data?.registrationToken
const registered = await call('POST', '/admin/register', null, { registrationToken, userInfo: { firstname: 'Fulfillment', lastname: 'Partner', password: 'Partner-Rehearsal-0123' } })
const partner = registered.json?.data?.token
expect('partner completes registration and signs in', 200, registered.status)
if (!partner) throw new Error('the partner has no session')

const cm = '/content-manager/collection-types/'
// What the job needs.
for (const uid of ['api::order.order', 'api::inventory-item.inventory-item', 'api::product.product', 'api::shipping-rate.shipping-rate']) {
  expect(`partner reads ${uid}`, 200, (await call('GET', cm + uid, partner)).status)
}
// What it must never reach.
for (const uid of ['api::refund.refund', 'api::payment-event.payment-event', 'api::audit-log.audit-log', 'api::email-log.email-log', 'api::review.review', 'api::supplier.supplier']) {
  expect(`partner cannot read ${uid}`, 403, (await call('GET', cm + uid, partner)).status)
}
expect('partner cannot create a refund', 403, (await call('POST', cm + 'api::refund.refund', partner, { amount: 1 })).status)
expect('partner cannot create a product', 403, (await call('POST', cm + 'api::product.product', partner, { name: 'x' })).status)
expect('partner cannot delete an order', 403, (await call('DELETE', cm + 'api::order.order/nonexistent', partner)).status)
expect('partner cannot read store settings', 403, (await call('GET', '/content-manager/single-types/api::store-setting.store-setting', partner)).status)
expect('partner cannot change store settings', 403, (await call('PUT', '/content-manager/single-types/api::store-setting.store-setting', partner, { checkoutEnabled: true })).status)
expect('partner cannot open sales analytics', 403, (await call('GET', '/kanjo-ops/analytics?from=2026-01-01&to=2026-12-31', partner)).status)
expect('partner cannot open supplier imports', 403, (await call('GET', '/kanjo-ops/imports/batches', partner)).status)
expect('partner cannot open TikTok operations', 403, (await call('GET', '/kanjo-ops/tiktok', partner)).status)
expect('partner cannot list administrators', 403, (await call('GET', '/admin/users', partner)).status)
expect('partner cannot create an API token', 403, (await call('POST', '/admin/api-tokens', partner, { name: 'x', type: 'full-access' })).status)
expect('partner cannot change roles', 403, (await call('GET', '/admin/roles', partner)).status)
// The owner, for contrast, can.
expect('owner opens sales analytics', 200, (await call('GET', '/kanjo-ops/analytics?from=2026-01-01&to=2026-12-31', owner)).status)
expect('owner reads refunds', 200, (await call('GET', cm + 'api::refund.refund', owner)).status)
expect('owner reads the audit log', 200, (await call('GET', cm + 'api::audit-log.audit-log', owner)).status)
const audit = (await call('GET', cm + 'api::audit-log.audit-log?pageSize=50', owner)).json?.results ?? []
expect('the invitation is in the audit log', true, audit.some((entry) => entry.action === 'admin.user.created'))

if (failed) process.exit(1)
