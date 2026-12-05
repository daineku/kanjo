/**
 * Public endpoints that third parties call, under a path that names no brand.
 *
 * A marketplace stores the redirect and webhook URLs it is given. Once
 * registered they are expensive to change, so they must not carry a project
 * codename or depend on the admin plugin's internal id:
 *
 *   GET  /api/integrations/tiktok/oauth/callback
 *   POST /api/integrations/tiktok/webhook
 *
 * Both are unauthenticated at the HTTP layer by necessity and verified by the
 * handlers themselves (signed OAuth `state`; HMAC over the raw webhook body).
 * The older plugin-scoped paths (`/api/kanjo-ops/tiktok/…`) still work.
 *
 * The HOST these are served on comes from PUBLIC_URL, or from
 * TIKTOK_CALLBACK_BASE_URL when the CMS is reached through a different public
 * hostname than its admin. See src/tiktok/config.ts `tikTokPublicUrls`.
 */
export default {
  routes: [
    { method: 'POST', path: '/integrations/tiktok/webhook', handler: 'storefront.tiktokWebhook', config: { auth: false } },
    { method: 'GET', path: '/integrations/tiktok/oauth/callback', handler: 'storefront.tiktokCallback', config: { auth: false } },
  ],
};
