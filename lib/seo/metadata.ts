import type { Metadata } from 'next'

import type { Article, ImageRef, SiteSettings } from '@/lib/content/types'
import {
  GAME_NAME,
  GAME_PATH,
  SITE_DESCRIPTION,
  SITE_NAME,
  SITE_TITLE,
  SITE_TITLE_TEMPLATE,
  SOCIAL_IMAGE,
} from '@/lib/brand'
import { shouldNoIndex } from '@/lib/runtime/mode'

/**
 * Metadata construction.
 *
 * Daineku's SEO is a starting point rather than a model: it has a sitemap and
 * per-model `generateMetadata`, and it has no `metadataBase`, no canonical URLs,
 * no robots.txt, no Twitter card and no structured data — and its root layout
 * title is still the scaffold's "JDM Builds" rather than the configured site
 * title. What is reused is the SHAPE (root defaults plus a per-page override
 * that falls back to content fields); what is added is everything above.
 *
 * One rule throughout: NOTHING IS INVENTED. A field with no configured value is
 * omitted, so the site never asserts a release date, a platform or a handle that
 * nobody has stated.
 */

/**
 * The site origin, used for canonical URLs and absolute social images.
 *
 * `NEXT_PUBLIC_SITE_URL` wins so a preview deployment can describe itself
 * honestly; otherwise the configured primary domain; otherwise localhost, which
 * is correct for development and never ships, because a production build that
 * has neither is a misconfiguration worth noticing.
 */
export function siteOrigin(settings: SiteSettings): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim() || settings.primaryDomain.trim()
  const origin = configured || 'http://localhost:3000'
  return origin.replace(/\/+$/, '')
}

export function absoluteUrl(settings: SiteSettings, pathname: string): string {
  const path = pathname.startsWith('/') ? pathname : `/${pathname}`
  return `${siteOrigin(settings)}${path === '/' ? '' : path}`
}

function toOgImage(settings: SiteSettings, image: ImageRef | undefined) {
  if (!image) return undefined
  return [
    {
      url: image.src.startsWith('http') ? image.src : absoluteUrl(settings, image.src),
      width: image.width,
      height: image.height,
      alt: image.alt || undefined,
    },
  ]
}

/** The default social image: the LAPFIRE wordmark over the hero photograph. */
function defaultImages(settings: SiteSettings) {
  return toOgImage(settings, SOCIAL_IMAGE)
}

function twitterFor(
  settings: SiteSettings,
  title: string,
  description: string,
  images: ReturnType<typeof toOgImage>,
) {
  return {
    card: images ? ('summary_large_image' as const) : ('summary' as const),
    title,
    description,
    ...(settings.seo.twitterHandle ? { site: settings.seo.twitterHandle } : {}),
    ...(images ? { images: images.map((image) => image.url) } : {}),
  }
}

/**
 * Root metadata: the defaults every page inherits.
 *
 * The NAME, the title template and the default description come from
 * lib/brand.ts, not from the stored settings. `settings.title` and
 * `settings.seo.*` still describe the game in the content document and are
 * used for the game's own page - see buildGameMetadata.
 */
export function buildRootMetadata(settings: SiteSettings): Metadata {
  const origin = siteOrigin(settings)
  const images = defaultImages(settings)

  return {
    // Without metadataBase, Next emits relative OG image URLs, which most
    // scrapers refuse.
    metadataBase: new URL(origin),
    title: {
      default: SITE_TITLE,
      template: SITE_TITLE_TEMPLATE,
    },
    description: SITE_DESCRIPTION,
    applicationName: SITE_NAME,
    // NO canonical here. A canonical in the root metadata is inherited by
    // every page that does not state its own - the 404, the cart, the order
    // page - and tells a crawler they are all the homepage. Each indexable
    // page states its own; the homepage's is in buildHomeMetadata.
    openGraph: {
      type: 'website',
      siteName: SITE_NAME,
      title: SITE_TITLE,
      description: SITE_DESCRIPTION,
      url: origin,
      locale: 'en_GB',
      ...(images ? { images } : {}),
    },
    twitter: twitterFor(settings, SITE_TITLE, SITE_DESCRIPTION, images),
    robots: {
      // Any non-production deployment, automatically - see lib/runtime/mode.ts.
      // Relying on someone setting NEXT_PUBLIC_NOINDEX per preview is how a
      // preview ends up indexed.
      index: !shouldNoIndex(),
      follow: !shouldNoIndex(),
    },
  }
}

/** The homepage: the root defaults, plus its own canonical URL. */
export function buildHomeMetadata(): Metadata {
  return { alternates: { canonical: '/' } }
}

/**
 * The game's stored description, or nothing.
 *
 * The content document's `seo.description` was written when the whole site was
 * the game's, and it describes the game. It is used for the game's page only.
 */
export function gameDescription(settings: SiteSettings): string | undefined {
  const value = settings.seo.description?.trim()
  return value ? value : undefined
}

/** Metadata for the game's own page. The title is the game's, set absolutely. */
export function buildGameMetadata(settings: SiteSettings): Metadata {
  const stored = settings.seo.title?.trim()
  // The stored title is honoured when it names the game; a blank one falls
  // back to the name alone. Either way the site name follows it once.
  const base = stored && stored.toLowerCase().includes('kanjo') ? stored : GAME_NAME
  const title = `${base} | ${SITE_NAME}`
  const description = gameDescription(settings) ?? `${GAME_NAME}, a driving simulator in development.`
  const images = toOgImage(settings, settings.seo.defaultSocialImage) ?? defaultImages(settings)
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: GAME_PATH },
    openGraph: {
      type: 'website',
      title,
      description,
      url: absoluteUrl(settings, GAME_PATH),
      siteName: SITE_NAME,
      ...(images ? { images } : {}),
    },
    twitter: twitterFor(settings, title, description, images),
  }
}

/** Metadata for one article. */
export function buildArticleMetadata(settings: SiteSettings, article: Article): Metadata {
  const url = absoluteUrl(settings, `/updates/${article.slug}`)
  const title = article.seo?.title ?? article.title
  const description = article.seo?.description ?? article.excerpt ?? SITE_DESCRIPTION
  const images =
    toOgImage(settings, article.seo?.socialImage) ??
    toOgImage(settings, article.cover) ??
    defaultImages(settings)

  return {
    title,
    description,
    alternates: { canonical: `/updates/${article.slug}` },
    openGraph: {
      type: 'article',
      title,
      description,
      url,
      siteName: SITE_NAME,
      publishedTime: article.publishedAt,
      ...(article.updatedAt ? { modifiedTime: article.updatedAt } : {}),
      ...(article.author ? { authors: [article.author] } : {}),
      ...(article.tags.length > 0 ? { tags: article.tags } : {}),
      ...(images ? { images } : {}),
    },
    twitter: twitterFor(settings, title, description, images),
  }
}

/**
 * Metadata for a simple page that has no content entity of its own.
 *
 * A description is REQUIRED: every indexable page states its own, so no two
 * pages share the site's default. Open Graph and the Twitter card are both
 * restated in full, because Next replaces those objects rather than merging
 * them - a page that set only `openGraph.title` would publish the homepage's
 * Twitter title beside its own.
 */
export function buildPageMetadata(
  settings: SiteSettings,
  {
    title,
    description,
    path,
    noIndex = false,
  }: { title: string; description: string; path: string; noIndex?: boolean },
): Metadata {
  const images = defaultImages(settings)
  const fullTitle = `${title} | ${SITE_NAME}`
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: 'website',
      title: fullTitle,
      description,
      url: absoluteUrl(settings, path),
      siteName: SITE_NAME,
      ...(images ? { images } : {}),
    },
    twitter: twitterFor(settings, fullTitle, description, images),
    ...(noIndex ? { robots: { index: false, follow: true } } : {}),
  }
}
