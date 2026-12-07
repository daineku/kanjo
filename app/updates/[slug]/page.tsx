import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { Frame } from '@/components/kanjo/Frame'
import { resolveContentSource } from '@/lib/content/source'
import { formatDate } from '@/lib/format'
import { buildArticleMetadata } from '@/lib/seo/metadata'
import { ArticleStructuredData } from '@/lib/seo/structuredData'
import { renderRichText } from '@/lib/richText'

/**
 * One development update.
 *
 * `generateStaticParams` means every article is prerendered and its URL works on
 * a direct hit and on a refresh, with no server round trip. Daineku's model page
 * is `force-dynamic`, which re-queries the database on every request and shows a
 * loading animation while it does — right for a database-backed catalogue,
 * unnecessary for content that only changes at build time.
 */

type Props = { params: Promise<{ slug: string }> }

export async function generateStaticParams() {
  const source = await resolveContentSource()
  const slugs = await source.listArticleSlugs()
  return slugs.map((slug) => ({ slug }))
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params
  const source = await resolveContentSource()
  const [settings, article] = await Promise.all([
    source.getSiteSettings(),
    source.getArticle(slug),
  ])

  // No metadata for a page that will 404 — otherwise the not-found page
  // inherits the title of an article that does not exist.
  if (!article) return {}

  return buildArticleMetadata(settings, article)
}

export default async function ArticlePage({ params }: Props) {
  const { slug } = await params
  const source = await resolveContentSource()
  const [settings, article] = await Promise.all([
    source.getSiteSettings(),
    source.getArticle(slug),
  ])

  if (!article) notFound()

  const body = renderRichText(article.body)

  return (
    <>
      <ArticleStructuredData settings={settings} article={article} />

      <article className="k-section">
        <div className="k-shell">
          <div className="k-reading">
            <p style={{ margin: 0 }}>
              {/* Guillemet rather than an arrow: Iceland has no U+2190 in its
                  cmap, and the canon's idiom for an action is bracketed ASCII
                  ("WRITE TO DISK [ENTER]"), not arrow glyphs. */}
              <Link className="k-small k-back-link" href="/updates" prefetch={false}>
                &laquo; Updates
              </Link>
            </p>

            <header className="k-article-head">
              <h1 className="k-section-title">{article.title}</h1>
              <p className="k-small k-article-meta">
                <time dateTime={article.publishedAt}>{formatDate(article.publishedAt)}</time>
                {article.author && <span> / {article.author}</span>}
                {article.updatedAt && article.updatedAt !== article.publishedAt && (
                  <span>
                    {' '}
                    / updated <time dateTime={article.updatedAt}>{formatDate(article.updatedAt)}</time>
                  </span>
                )}
              </p>
              {article.tags.length > 0 && (
                <ul className="k-article-tags">
                  {article.tags.map((tag) => (
                    <li key={tag} className="k-small">
                      {tag}
                    </li>
                  ))}
                </ul>
              )}
            </header>

            {article.cover && (
              <Frame
                ratio={`${article.cover.width} / ${article.cover.height}`}
                className="k-article-cover"
              >
                <Image
                  src={article.cover.src}
                  alt={article.cover.alt}
                  width={article.cover.width}
                  height={article.cover.height}
                  priority
                  sizes="(max-width: 930px) 100vw, 930px"
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
              </Frame>
            )}

            {body && (
              <div
                className="k-body k-prose k-rt"
                style={{ marginTop: 'clamp(32px, 4vw, 56px)' }}
              >
                {body}
              </div>
            )}

            {article.externalSource && (
              <p
                className="k-small"
                style={{
                  marginTop: 'clamp(32px, 4vw, 56px)',
                  paddingTop: 'var(--k-space-lg)',
                  borderTop: 'var(--k-thin-width) solid var(--k-divider)',
                  color: 'var(--k-text-secondary)',
                }}
              >
                Also posted on{' '}
                <a
                  href={article.externalSource.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="k-publisher-link"
                >
                  {article.externalSource.label}
                </a>
              </p>
            )}
          </div>
        </div>
      </article>
    </>
  )
}
