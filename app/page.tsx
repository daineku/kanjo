import { GameIntro } from '@/components/sections/GameIntro'
import { HeroSection } from '@/components/sections/HeroSection'
import { renderSection } from '@/components/sections/registry'
import { PartsPromo } from '@/components/store/PartsPromo'
import { resolveContentSource } from '@/lib/content/source'
import type { Section } from '@/lib/content/types'
import { buildHomeMetadata } from '@/lib/seo/metadata'
import { SiteStructuredData } from '@/lib/seo/structuredData'
import { getCatalog } from '@/lib/store/client'
import { realProducts } from '@/lib/store/filter'
import { storeEnabled } from '@/lib/store/server'

/**
 * The homepage of LAPFIRE Motorsport.
 *
 * In order, and only where there is something real to show:
 *
 *   1. the photograph, the site's name and one sentence about what it is
 *   2. the way into LAPFIRE Parts        - when the store has real products
 *   3. The Kanjo, as a distinct project  - linking to the game's own page
 *   4. the project's own clips           - the TikTok block from the content
 *
 * The clips come last because they are a third-party embed: it loads only
 * when a visitor scrolls to it, and at the foot of the page that is never
 * during the first render.
 *
 * A server component, prerendered and revalidated. Nothing here is a client
 * component except the two small islands the media needs (the deferred video
 * and the TikTok embed), so the whole page is in the first HTML response.
 *
 * ── WHICH STORED SECTIONS APPEAR HERE ───────────────────────────────────────
 *
 * The content document was written when this page was the game's, so most of
 * its blocks describe the game: they are rendered on /the-kanjo, in their
 * stored order. The homepage takes the blocks that are about the cars and the
 * channels. Which is which is decided by block TYPE, in HOME_TYPES below; the
 * order, the copy and the published flag still come from the content.
 *
 * ── THE STORE NEVER HOLDS THE PAGE UP ───────────────────────────────────────
 *
 * With no store backend configured nothing is fetched. With one, the catalogue
 * read is the same cached, time-limited request the store pages use, and a
 * failure means "no store entry on the homepage" - never an error, and never
 * sample products standing in for real ones.
 */

/** Blocks about the real cars and the channels. Everything else is the game's. */
const HOME_TYPES: ReadonlySet<Section['type']> = new Set(['tiktok', 'social'])

const isHomeSection = (section: Section) => HOME_TYPES.has(section.type)

export const metadata = buildHomeMetadata()

export default async function HomePage() {
  const source = await resolveContentSource()
  const content = await source.getLandingContent()

  const catalog = storeEnabled() ? await getCatalog() : null
  const partsOpen = Boolean(catalog && realProducts(catalog).length > 0)

  const hero = content.sections.find((section) => section.type === 'hero')
  const heroConfig = hero?.type === 'hero' ? hero.config : undefined

  return (
    <>
      <SiteStructuredData settings={content.settings} />
      <HeroSection config={heroConfig} partsOpen={partsOpen} />
      {partsOpen && <PartsPromo />}
      {heroConfig && (
        <GameIntro config={heroConfig} settings={content.settings} links={content.links} variant="home" />
      )}
      {content.sections.filter(isHomeSection).map((section) => renderSection(section, content))}
    </>
  )
}
