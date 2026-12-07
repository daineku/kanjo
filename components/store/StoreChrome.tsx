import Link from 'next/link'
import type { ReactNode } from 'react'

import type { SiteSettings } from '@/lib/content/types'
import { BreadcrumbStructuredData, type Crumb } from '@/lib/seo/store'

import { StoreUnavailableMessage } from './StoreUnavailableMessage'

/**
 * Store page furniture: breadcrumbs, the page head, notices, and the calm
 * "unavailable" state.
 */

export function Breadcrumbs({ settings, crumbs }: { settings: SiteSettings; crumbs: Crumb[] }) {
  return (
    <>
      <BreadcrumbStructuredData settings={settings} crumbs={crumbs} />
      <nav aria-label="Breadcrumb" className="k-store-crumbs">
        <ol>
          {crumbs.map((crumb, index) => {
            const last = index === crumbs.length - 1
            return (
              <li key={crumb.path} className="k-small">
                {last ? (
                  <span aria-current="page">{crumb.name}</span>
                ) : (
                  <Link href={crumb.path} prefetch={false}>
                    {crumb.name}
                  </Link>
                )}
              </li>
            )
          })}
        </ol>
      </nav>
    </>
  )
}

/** The store's section wrapper: the site's shell and spine, without the title animation. */
export function StoreSection({
  id,
  eyebrow,
  heading,
  standfirst,
  level = 2,
  action,
  children,
  className = '',
}: {
  id?: string
  eyebrow?: string
  heading?: string
  standfirst?: ReactNode
  level?: 1 | 2
  action?: { label: string; href: string }
  children?: ReactNode
  className?: string
}) {
  const Heading = level === 1 ? 'h1' : 'h2'
  const headingId = id ? `${id}-heading` : undefined
  return (
    <section id={id} className={`k-store-section ${className}`.trim()} aria-labelledby={heading ? headingId : undefined}>
      <div className="k-shell">
        {(eyebrow || heading || action) && (
          <header className="k-store-section-head">
            <div>
              {eyebrow && <p className="k-eyebrow">{eyebrow}</p>}
              {heading && (
                <Heading id={headingId} className={level === 1 ? 'k-section-title' : 'k-store-h2'}>
                  {heading}
                </Heading>
              )}
              {standfirst && <div className="k-body k-store-standfirst">{standfirst}</div>}
            </div>
            {action && (
              <Link href={action.href} prefetch={false} className="k-store-button k-store-button--quiet">
                {action.label}
              </Link>
            )}
          </header>
        )}
        {children}
      </div>
    </section>
  )
}

export function Notice({
  tone = 'info',
  title,
  children,
}: {
  tone?: 'info' | 'warning'
  title?: string
  children?: ReactNode
}) {
  return (
    <div className="k-store-notice" data-tone={tone} role={tone === 'warning' ? 'note' : undefined}>
      {title && <p className="k-small k-store-notice-title">{title}</p>}
      {children && <div className="k-store-notice-body">{children}</div>}
    </div>
  )
}

/**
 * The store's backend could not be reached.
 *
 * AN OUTAGE IS AN ERROR, NOT A PAGE. This used to render a calm "temporarily
 * unavailable" message with a 200 status, which had two consequences nobody
 * wanted: a crawler saw a thin page where a product used to be (a soft 404),
 * and - because store pages are regenerated in the background - that thin
 * page REPLACED the good cached one for the next five minutes.
 *
 * So at request time this throws. For a page that has been generated before,
 * Next keeps serving the last good copy and tries again later; for one that
 * has not, the response is a 5xx with the message in app/(store)/error.tsx,
 * which tells a crawler to come back rather than to drop the URL.
 *
 * During `next build` there is no earlier copy to fall back to and a throw
 * would fail the whole deployment over an optional backend, so the build gets
 * the plain message instead; the first successful regeneration replaces it.
 */
export class StoreUnavailableError extends Error {
  constructor() {
    super('The store backend could not be reached.')
    this.name = 'StoreUnavailableError'
  }
}

export function StoreUnavailable() {
  if (process.env.NEXT_PHASE !== 'phase-production-build') throw new StoreUnavailableError()
  return <StoreUnavailableMessage />
}

export function SampleCatalogNotice() {
  return (
    <div className="k-shell">
      <Notice tone="warning" title="Development sample catalogue">
        <p>
          Products marked SAMPLE are test data for developing this site. They are not real merchandise, are not for
          sale and will not be shipped.
        </p>
      </Notice>
    </div>
  )
}
