import type { Metadata } from 'next'

import { ArticleRow } from '@/components/sections/ContentSections'
import { EmptyNotice, Section } from '@/components/kanjo/Section'
import { resolveContentSource } from '@/lib/content/source'
import { GAME_NAME, SITE_NAME } from '@/lib/brand'
import { buildPageMetadata } from '@/lib/seo/metadata'

/**
 * The updates index.
 *
 * Renders the same `ArticleRow` the landing page's updates section does, so the
 * two cannot drift apart into two slightly different article treatments.
 */

export async function generateMetadata(): Promise<Metadata> {
  const source = await resolveContentSource()
  const settings = await source.getSiteSettings()

  return buildPageMetadata(settings, {
    title: 'Updates',
    description: `Development updates and technical write-ups on ${GAME_NAME}, the driving simulator from ${SITE_NAME}.`,
    path: '/updates',
  })
}

export default async function UpdatesIndexPage() {
  const source = await resolveContentSource()
  const articles = await source.listArticles()

  return (
    <Section
      id="updates"
      headingLevel={1}
      header={{
        eyebrow: 'Development log',
        heading: 'Updates',
      }}
    >
      {articles.length === 0 ? (
        <EmptyNotice>No updates have been published yet.</EmptyNotice>
      ) : (
        <ul className="k-grid k-grid--rows">
          {articles.map((article) => (
            <li key={article.slug}>
              <ArticleRow article={article} />
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}
