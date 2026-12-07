import type { Article, SiteSettings } from '@/lib/content/types'

import { GAME_NAME, GAME_PATH, SITE_DESCRIPTION, SITE_NAME, SITE_SHORT_NAME, WORDMARK } from '@/lib/brand'

import { absoluteUrl, siteOrigin } from './metadata'

/**
 * JSON-LD structured data.
 *
 * THE ONE RULE HERE IS THAT A FIELD IS EMITTED ONLY IF IT IS CONFIGURED.
 * Structured data is a machine-readable set of assertions about a product, so
 * inventing a `datePublished`, an `applicationCategory`, an `operatingSystem` or
 * a `genre` is not a harmless placeholder — it is a false claim in a format
 * built to be trusted. Every optional field below is conditional, and the
 * VideoGame node is omitted entirely when `seo.game` is absent.
 *
 * Emitted via a `<script type="application/ld+json">` whose content is
 * `JSON.stringify` output. That is not an HTML-injection route the way
 * `dangerouslySetInnerHTML` with author text would be: the value is serialised
 * JSON of typed fields, and `<` is escaped below so a string containing
 * "</script>" cannot close the element.
 */

export function JsonLd({ data }: { data: Record<string, unknown> }) {
  return (
    <script
      type="application/ld+json"
      // Escaping `<` is what makes this safe: a content string containing
      // "</script>" would otherwise terminate the block early.
      dangerouslySetInnerHTML={{
        __html: JSON.stringify(data).replace(/</g, '\\u003c'),
      }}
    />
  )
}

/**
 * Organization + WebSite, on the homepage.
 *
 * The Organization is LAPFIRE Motorsport and says three things: its name, its
 * URL (this site) and its logo (the approved wordmark). No address, founding
 * date, legal name or social profile is stated, because none has been
 * supplied for LAPFIRE - the channels in the settings document belong to the
 * game and are attached to the game's node on its own page.
 */
export function SiteStructuredData({ settings }: { settings: SiteSettings }) {
  const origin = siteOrigin(settings)
  return (
    <JsonLd
      data={{
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'Organization',
            '@id': `${origin}/#organization`,
            name: SITE_NAME,
            url: origin,
            logo: {
              '@type': 'ImageObject',
              url: absoluteUrl(settings, WORDMARK.src),
              width: WORDMARK.width,
              height: WORDMARK.height,
            },
          },
          {
            '@type': 'WebSite',
            '@id': `${origin}/#website`,
            name: SITE_NAME,
            alternateName: SITE_SHORT_NAME,
            url: origin,
            description: SITE_DESCRIPTION,
            publisher: { '@id': `${origin}/#organization` },
          },
        ],
      }}
    />
  )
}

/**
 * VideoGame, on the game's own page - and only when the content configures
 * `seo.game`.
 *
 * THE PUBLISHER'S `url` IS THE PUBLISHER'S OWN SITE, NOT THIS ONE. The stored
 * publisher is the studio; emitting this site's origin as its URL would merge
 * two identities into one. Only its name and URL are stated.
 *
 * `gamePlatform` and `datePublished` are emitted ONLY when configured. Neither
 * has been announced, so neither appears, and no Offer is published: the game
 * cannot be bought or downloaded.
 */
export function GameStructuredData({ settings }: { settings: SiteSettings }) {
  const game = settings.seo.game
  if (!game) return null
  const origin = siteOrigin(settings)
  const url = absoluteUrl(settings, GAME_PATH)
  const publisherName = settings.publisher?.name?.trim()
  const publisherUrl = settings.publisher?.url?.trim()
  const description = settings.seo.description?.trim()
  // The game's own channels. Only URLs that actually exist.
  const sameAs = settings.social.map((link) => link.url.trim()).filter((value) => value !== '')

  return (
    <JsonLd
      data={{
        '@context': 'https://schema.org',
        '@type': 'VideoGame',
        '@id': `${url}#game`,
        name: game.name ?? GAME_NAME,
        url,
        ...(description ? { description } : {}),
        ...(publisherName && publisherUrl
          ? { publisher: { '@type': 'Organization', name: publisherName, url: publisherUrl } }
          : {}),
        ...(sameAs.length > 0 ? { sameAs } : {}),
        ...(game.genre && game.genre.length > 0 ? { genre: game.genre } : {}),
        ...(game.platforms && game.platforms.length > 0 ? { gamePlatform: game.platforms } : {}),
        ...(game.releaseDate ? { datePublished: game.releaseDate } : {}),
        isPartOf: { '@id': `${origin}/#website` },
      }}
    />
  )
}

/** BreadcrumbList for a page one level under the homepage. */
export function PageBreadcrumbs({
  settings,
  crumbs,
}: {
  settings: SiteSettings
  crumbs: { name: string; path: string }[]
}) {
  if (crumbs.length < 2) return null
  return (
    <JsonLd
      data={{
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: crumbs.map((crumb, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          name: crumb.name,
          item: absoluteUrl(settings, crumb.path),
        })),
      }}
    />
  )
}

/** BlogPosting for one article. */
export function ArticleStructuredData({
  settings,
  article,
}: {
  settings: SiteSettings
  article: Article
}) {
  const origin = siteOrigin(settings)
  const url = absoluteUrl(settings, `/updates/${article.slug}`)
  const cover = article.seo?.socialImage ?? article.cover

  /**
   * The publisher is INLINE here, not an `@id` reference.
   *
   * An article page emits only this one node — the Organization lives in the
   * landing page's graph — so `{'@id': origin + '/#organization'}` was a
   * reference to a node that is not in this document. A dangling `@id` is not a
   * harmless no-op: a consumer either drops the publisher or has to go and
   * fetch another page to resolve it. Stating the two fields costs nothing.
   */
  const publisherName = settings.publisher?.name?.trim()
  const publisherUrl = settings.publisher?.url?.trim()
  const publisher =
    publisherName && publisherUrl
      ? {
          publisher: {
            '@type': 'Organization',
            '@id': `${origin}/#publisher`,
            name: publisherName,
            url: publisherUrl,
          },
        }
      : {}

  return (
    <JsonLd
      data={{
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        '@id': `${url}#article`,
        headline: article.title,
        description: article.seo?.description ?? article.excerpt,
        url,
        mainEntityOfPage: url,
        datePublished: article.publishedAt,
        // dateModified is only stated when the content states it. Defaulting it
        // to the publish date would assert that nothing has ever been edited.
        ...(article.updatedAt ? { dateModified: article.updatedAt } : {}),
        ...(article.author ? { author: { '@type': 'Person', name: article.author } } : {}),
        ...publisher,
        ...(article.tags.length > 0 ? { keywords: article.tags.join(', ') } : {}),
        ...(cover
          ? {
              image: cover.src.startsWith('http')
                ? cover.src
                : absoluteUrl(settings, cover.src),
            }
          : {}),
        isPartOf: { '@id': `${origin}/#website` },
      }}
    />
  )
}
