import { GAME_NAME, GAME_PATH } from '../brand.ts'
import type { NavItem, SiteSettings } from '../content/types.ts'

/**
 * The site's navigation, assembled in code.
 *
 * The stored `nav` and footer links are CONTENT: in production they live in a
 * shared Supabase document that is not edited as part of a deployment. Two
 * destinations cannot depend on somebody editing that row at the right
 * moment:
 *
 *   Parts       exists exactly when the store does (lib/store/config), so it
 *               can never point at a 404 on a deployment with no backend.
 *   The Kanjo   the game's own page, which this codebase adds.
 *
 * Both are added here; whatever the stored document lists follows them, minus
 * anything that would duplicate one. An editor's own items are kept.
 *
 * Pure: takes the flag as an argument, so it is usable from a test.
 */

type NavSource = Pick<SiteSettings, 'nav' | 'footer'>

const PARTS: NavItem = { label: 'Parts', href: '/parts', visible: true }
const GAME: NavItem = { label: GAME_NAME, href: GAME_PATH, visible: true }
const POLICIES: NavItem = { label: 'Store policies', href: '/policies', visible: true }

const clean = (href: string) => href.replace(/\/+$/, '') || '/'
const has = (items: NavItem[], href: string) => items.some((item) => clean(item.href) === href)

/** "UPDATES" in the stored document becomes "Updates"; the stylesheet sets the case. */
function sentence(label: string): string {
  const trimmed = label.trim()
  if (trimmed !== trimmed.toUpperCase()) return trimmed
  return trimmed.charAt(0) + trimmed.slice(1).toLowerCase()
}

const stored = (items: NavItem[]) =>
  items
    .filter((item) => item.visible !== false && item.href.trim() !== '' && item.label.trim() !== '')
    // A fragment link into the old one-page homepage has no target any more.
    .filter((item) => !item.href.startsWith('/#') && !item.href.startsWith('#'))
    .map((item) => ({ ...item, label: sentence(item.label) }))

/** The header: Parts (when the store exists), The Kanjo, then the stored items. */
export function siteNav(settings: NavSource, storeEnabled: boolean): NavItem[] {
  const rest = stored(settings.nav).filter(
    (item) => clean(item.href) !== PARTS.href && clean(item.href) !== GAME.href && clean(item.href) !== '/',
  )
  return [...(storeEnabled ? [PARTS] : []), GAME, ...rest]
}

/** The footer: the header's destinations, the stored footer links, store policies. */
export function footerNav(settings: NavSource, storeEnabled: boolean): NavItem[] {
  const primary = siteNav(settings, storeEnabled)
  const extra = stored(settings.footer.links).filter((item) => !has(primary, clean(item.href)))
  const policies = storeEnabled && !has([...primary, ...extra], POLICIES.href) ? [POLICIES] : []
  return [...primary, ...extra, ...policies]
}
