import type { Metadata } from 'next'

import { GameIntro } from '@/components/sections/GameIntro'
import { renderSection } from '@/components/sections/registry'
import { GAME_NAME, GAME_PATH } from '@/lib/brand'
import { resolveContentSource } from '@/lib/content/source'
import type { Section } from '@/lib/content/types'
import { buildGameMetadata } from '@/lib/seo/metadata'
import { GameStructuredData, PageBreadcrumbs } from '@/lib/seo/structuredData'

/**
 * The Kanjo - the racing game's own page.
 *
 * The game keeps its name and gets an address of its own, so it stays
 * independently findable inside the LAPFIRE site: its own title, its own
 * description, its own canonical URL and its own VideoGame record.
 *
 * Everything on it is the content document's: the opening block is the stored
 * hero copy, and the blocks below are the stored sections in their stored
 * order - the description, the footage, the development log. The two block
 * types the homepage shows (see app/page.tsx) are left out so nothing is
 * published twice.
 *
 * It says the game is in development because the content says so. It states no
 * release date, platform or price, and offers no purchase or download, because
 * none exists.
 */

const HOME_ONLY: ReadonlySet<Section['type']> = new Set(['hero', 'tiktok', 'social'])

export async function generateMetadata(): Promise<Metadata> {
  const source = await resolveContentSource()
  return buildGameMetadata(await source.getSiteSettings())
}

export default async function GamePage() {
  const source = await resolveContentSource()
  const content = await source.getLandingContent()

  const hero = content.sections.find((section) => section.type === 'hero')
  const heroConfig = hero?.type === 'hero' ? hero.config : undefined

  return (
    <>
      <GameStructuredData settings={content.settings} />
      <PageBreadcrumbs
        settings={content.settings}
        crumbs={[
          { name: 'Home', path: '/' },
          { name: GAME_NAME, path: GAME_PATH },
        ]}
      />
      {heroConfig ? (
        <GameIntro config={heroConfig} settings={content.settings} links={content.links} variant="page" />
      ) : (
        <section className="k-section" aria-labelledby="game-title">
          <div className="k-shell">
            <h1 id="game-title" className="k-section-title">
              {GAME_NAME}
            </h1>
          </div>
        </section>
      )}
      {content.sections.filter((section) => !HOME_ONLY.has(section.type)).map((section) => renderSection(section, content))}
    </>
  )
}
