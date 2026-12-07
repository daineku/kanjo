/**
 * The domain-migration rules, and the navigation that code now owns.
 *
 *   node lib/seo/domain.test.ts
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { GAME_NAME, GAME_PATH, SITE_NAME, SITE_TITLE, SITE_TITLE_TEMPLATE } from '../brand.ts'
import { footerNav, siteNav } from '../store/nav.ts'
import { canonicalOrigin, legacyHosts, legacyRedirects, legacyRootTarget, resolveLegacyRedirect } from './domain.ts'

const ON = {
  NEXT_PUBLIC_SITE_URL: 'https://www.new-domain.example',
  LEGACY_HOSTS: 'thekanjo.com, www.thekanjo.com',
  LEGACY_REDIRECT_ENABLED: 'true',
}

test('NOTHING REDIRECTS BY DEFAULT', () => {
  // The state of every deployment today. The old site must keep answering.
  assert.deepEqual(legacyRedirects({}), [])
  assert.deepEqual(legacyRedirects({ NEXT_PUBLIC_SITE_URL: 'https://www.thekanjo.com' }), [])
  assert.equal(resolveLegacyRedirect({}, 'www.thekanjo.com', '/updates'), null)
})

test('each of the three variables is required', () => {
  for (const missing of ['NEXT_PUBLIC_SITE_URL', 'LEGACY_HOSTS', 'LEGACY_REDIRECT_ENABLED'] as const) {
    const env = { ...ON, [missing]: undefined }
    assert.deepEqual(legacyRedirects(env), [], `without ${missing}`)
  }
  // Only the exact string. "1" and "yes" are typos, not a decision.
  for (const value of ['1', 'yes', 'TRUE', ' true']) {
    assert.deepEqual(legacyRedirects({ ...ON, LEGACY_REDIRECT_ENABLED: value }), [], value)
  }
})

test('a canonical origin that is not a plain https origin switches the rules off', () => {
  for (const bad of ['http://www.new-domain.example', 'www.new-domain.example', 'https://user:pw@new-domain.example', 'https://localhost', 'not a url']) {
    assert.equal(canonicalOrigin({ NEXT_PUBLIC_SITE_URL: bad }), null, bad)
    assert.deepEqual(legacyRedirects({ ...ON, NEXT_PUBLIC_SITE_URL: bad }), [], bad)
  }
})

test('legacy hosts are normalised, and junk is dropped', () => {
  assert.deepEqual(legacyHosts({ LEGACY_HOSTS: ' TheKanjo.com ,www.thekanjo.com,,thekanjo.com, https://x.com, *.thekanjo.com ' }), [
    'thekanjo.com',
    'www.thekanjo.com',
  ])
})

test('THE CANONICAL HOST IS NEVER REDIRECTED TO ITSELF', () => {
  // Listing the new domain among the old ones would be a loop on the live site.
  const env = { ...ON, LEGACY_HOSTS: 'www.new-domain.example, thekanjo.com' }
  const hosts = legacyRedirects(env).map((rule) => rule.has[0]!.value)
  assert.ok(!hosts.includes('www.new-domain.example'))
  assert.equal(resolveLegacyRedirect(env, 'www.new-domain.example', '/parts'), null)
  assert.deepEqual(legacyRedirects({ ...ON, LEGACY_HOSTS: 'www.new-domain.example' }), [])
})

test('paths are preserved, permanently, and the query string survives', () => {
  for (const rule of legacyRedirects(ON)) assert.equal(rule.permanent, true)
  const go = (path: string, search = '') => resolveLegacyRedirect(ON, 'www.thekanjo.com', path, search)
  assert.equal(go('/updates'), 'https://www.new-domain.example/updates')
  assert.equal(go('/updates/site-foundation'), 'https://www.new-domain.example/updates/site-foundation')
  assert.equal(go('/parts/some-part'), 'https://www.new-domain.example/parts/some-part')
  assert.equal(go('/privacy'), 'https://www.new-domain.example/privacy')
  // An emailed order link carries a one-time token.
  assert.equal(go('/orders/LF-10042', '?t=abcdefghijklmnop'), 'https://www.new-domain.example/orders/LF-10042?t=abcdefghijklmnop')
  assert.equal(resolveLegacyRedirect(ON, 'THEKANJO.COM:443', '/terms'), 'https://www.new-domain.example/terms')
})

test('API, webhook, callback and build-asset routes stay on the old host', () => {
  const go = (path: string) => resolveLegacyRedirect(ON, 'www.thekanjo.com', path)
  for (const path of ['/api/store/revalidate', '/api/store/checkout', '/api/store/orders/lookup', '/admin', '/admin/auth/callback', '/admin/login', '/_next/static/chunks/main.js', '/_next/image']) {
    assert.equal(go(path), null, path)
  }
  // A page whose name merely STARTS with an exempt word is still a page.
  assert.equal(go('/administration'), 'https://www.new-domain.example/administration')
  assert.equal(go('/apiary'), 'https://www.new-domain.example/apiary')
})

test('the generated source pattern exempts exactly those prefixes', () => {
  const rule = legacyRedirects(ON).find((entry) => entry.source !== '/')!
  const inner = rule.source.slice('/:path('.length, -1)
  const matches = (path: string) => new RegExp(`^${inner}$`).test(path.replace(/^\//, ''))
  assert.equal(matches('/updates/site-foundation'), true)
  assert.equal(matches('/administration'), true)
  assert.equal(matches('/api/store/revalidate'), false)
  assert.equal(matches('/api'), false)
  assert.equal(matches('/admin/auth/callback'), false)
  assert.equal(matches('/_next/static/x.js'), false)
})

test('the old homepage goes to the new homepage unless a target is configured', () => {
  assert.equal(resolveLegacyRedirect(ON, 'thekanjo.com', '/'), 'https://www.new-domain.example/')
  const mapped = { ...ON, LEGACY_ROOT_TARGET: '/the-kanjo' }
  assert.equal(resolveLegacyRedirect(mapped, 'thekanjo.com', '/'), 'https://www.new-domain.example/the-kanjo')
  assert.equal(legacyRedirects(mapped)[0]!.destination, 'https://www.new-domain.example/the-kanjo')
  // Never an external URL, a protocol-relative one, or an exempt route.
  for (const bad of ['https://evil.example', '//evil.example', 'the-kanjo', '/api/store', '/admin', '/a b']) {
    assert.equal(legacyRootTarget({ LEGACY_ROOT_TARGET: bad }), '/', bad)
  }
})

// ── Brand and navigation ─────────────────────────────────────────────────────

const stored = {
  nav: [
    { label: 'UPDATES', href: '/updates', visible: true },
    { label: 'GAME', href: '/#game', visible: true },
    { label: 'HIDDEN', href: '/hidden', visible: false },
  ],
  footer: {
    copyrightHolder: 'x',
    links: [
      { label: 'PRIVACY', href: '/privacy', visible: true },
      { label: 'UPDATES', href: '/updates', visible: true },
    ],
  },
}

test('the three names are distinct and the title names the brand once', () => {
  assert.equal(SITE_NAME, 'LAPFIRE Motorsport')
  assert.equal(GAME_NAME, 'The Kanjo')
  assert.equal(SITE_TITLE_TEMPLATE, '%s | LAPFIRE Motorsport')
  assert.equal(SITE_TITLE.match(/LAPFIRE/g)?.length, 1)
})

test('the header carries the game page whatever the stored navigation says', () => {
  const off = siteNav(stored, false).map((item) => item.href)
  assert.deepEqual(off, [GAME_PATH, '/updates'])
  const on = siteNav(stored, true).map((item) => item.href)
  assert.deepEqual(on, ['/parts', GAME_PATH, '/updates'])
  // Stored upper-case labels are set in sentence case; fragment links into the
  // old one-page homepage and hidden items are dropped.
  assert.deepEqual(siteNav(stored, false).map((item) => item.label), ['The Kanjo', 'Updates'])
})

test('PARTS is in the navigation exactly when the store exists', () => {
  assert.equal(siteNav(stored, false).some((item) => item.href === '/parts'), false)
  assert.equal(footerNav(stored, false).some((item) => item.href === '/policies'), false)
  assert.equal(footerNav(stored, true).some((item) => item.href === '/policies'), true)
  // Nothing is listed twice.
  const hrefs = footerNav(stored, true).map((item) => item.href)
  assert.equal(new Set(hrefs).size, hrefs.length)
})
