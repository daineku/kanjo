/**
 * Moving the site to a new domain, as configuration.
 *
 * ── NOTHING HERE IS ACTIVE UNTIL THREE VARIABLES SAY SO ─────────────────────
 *
 *   NEXT_PUBLIC_SITE_URL     the canonical origin: every canonical link, the
 *                            sitemap, robots.txt, Open Graph URLs and the
 *                            structured data are built from it already
 *   LEGACY_HOSTS             the old hostnames, comma-separated
 *                            (e.g. "thekanjo.com,www.thekanjo.com")
 *   LEGACY_REDIRECT_ENABLED  the literal string "true"
 *
 * With any of the three missing - which is the state of every deployment
 * today - this module returns no rules and the old site answers on its own
 * hostname exactly as before. No hostname is written in this file: the new
 * domain has not been confirmed, and a permanent redirect to a guessed one is
 * not something a search engine forgets quickly.
 *
 * ── WHAT THE RULES DO WHEN THEY ARE ON ──────────────────────────────────────
 *
 * A request that arrives on a legacy host is answered with a PERMANENT
 * redirect to the same path on the canonical origin. Next carries the query
 * string across by itself, so an order link (`/orders/LF-123?t=…`) arrives
 * intact.
 *
 * Three families of path are NOT redirected, because their callers are
 * machines that were given the old address and do not follow redirects, or
 * because the address is bound to the host:
 *
 *   /api/…     the payment webhook, the catalogue revalidation hook and the
 *              storefront's own POST endpoints
 *   /admin…    the editor's sign-in callback, which the auth provider only
 *              accepts on the hostname it was registered for
 *   /_next/…   build assets
 *
 * Those keep working on the old host until the services that call them have
 * been pointed at the new one (see the migration runbook, section D).
 *
 * LEGACY_ROOT_TARGET optionally sends the old homepage somewhere other than
 * the new homepage. The old site's homepage was the game's page; setting this
 * to "/the-kanjo" sends it to the game's page on the new domain. Unset, the
 * root goes to the root.
 *
 * Pure: a function of an environment object, so the tests exercise the real
 * rules (lib/seo/domain.test.ts) and next.config.ts only supplies process.env.
 */

export type DomainEnv = {
  NEXT_PUBLIC_SITE_URL?: string
  LEGACY_HOSTS?: string
  LEGACY_REDIRECT_ENABLED?: string
  LEGACY_ROOT_TARGET?: string
}

export type HostRedirect = {
  source: string
  has: { type: 'host'; value: string }[]
  destination: string
  permanent: true
}

/** Paths that stay on the old host. Kept in step with the comment above. */
export const LEGACY_EXEMPT_PREFIXES = ['api', 'admin', '_next'] as const

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

/** The canonical origin, if it is a usable https origin; otherwise null. */
export function canonicalOrigin(env: DomainEnv): URL | null {
  const raw = env.NEXT_PUBLIC_SITE_URL?.trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:') return null
    if (url.username || url.password) return null
    if (!HOSTNAME.test(url.hostname)) return null
    return url
  } catch {
    return null
  }
}

/** The legacy hostnames: lower-cased, de-duplicated, and only real hostnames. */
export function legacyHosts(env: DomainEnv): string[] {
  const hosts = (env.LEGACY_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter((host) => HOSTNAME.test(host))
  return [...new Set(hosts)]
}

/** A safe internal path for the old homepage, or "/" when unset or malformed. */
export function legacyRootTarget(env: DomainEnv): string {
  const raw = env.LEGACY_ROOT_TARGET?.trim()
  if (!raw || !/^\/[a-z0-9][a-z0-9/-]{0,120}$/.test(raw) || raw.includes('//')) return '/'
  if (LEGACY_EXEMPT_PREFIXES.some((prefix) => raw === `/${prefix}` || raw.startsWith(`/${prefix}/`))) return '/'
  return raw
}

/**
 * The redirect rules for next.config.ts. An empty list means "not migrating".
 *
 * Refuses to produce a rule that would redirect the canonical host to itself:
 * listing the new domain among the legacy hosts by mistake would otherwise be
 * a redirect loop on the live site.
 */
export function legacyRedirects(env: DomainEnv): HostRedirect[] {
  if (env.LEGACY_REDIRECT_ENABLED !== 'true') return []
  const origin = canonicalOrigin(env)
  if (!origin) return []
  const hosts = legacyHosts(env).filter((host) => host !== origin.hostname)
  if (hosts.length === 0) return []

  const target = origin.origin
  const root = legacyRootTarget(env)
  const exempt = LEGACY_EXEMPT_PREFIXES.map((prefix) => `${prefix}(?:/|$)`).join('|')

  return hosts.flatMap((host) => {
    const has = [{ type: 'host' as const, value: host }]
    return [
      { source: '/', has, destination: `${target}${root === '/' ? '/' : root}`, permanent: true as const },
      { source: `/:path((?!${exempt}).+)`, has, destination: `${target}/:path`, permanent: true as const },
    ]
  })
}

/**
 * Where a request on `host` for `pathname` goes, for tests and for the
 * runbook's worked examples. Mirrors the rules above; `null` means "served
 * here".
 */
export function resolveLegacyRedirect(env: DomainEnv, host: string, pathname: string, search = ''): string | null {
  const rules = legacyRedirects(env)
  const hostname = host.trim().toLowerCase().replace(/:\d+$/, '')
  if (!rules.some((rule) => rule.has[0]?.value === hostname)) return null
  const origin = canonicalOrigin(env)!.origin
  const path = pathname.startsWith('/') ? pathname : `/${pathname}`
  if (path === '/') {
    const root = legacyRootTarget(env)
    return `${origin}${root}${search}`
  }
  const first = path.split('/')[1] ?? ''
  if ((LEGACY_EXEMPT_PREFIXES as readonly string[]).includes(first)) return null
  return `${origin}${path}${search}`
}
