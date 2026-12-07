import type { ReactNode } from 'react'

import type { SectionHeader } from '@/lib/content/types'

/**
 * The one section wrapper, and the one section heading treatment.
 *
 * A page whose every block invents its own spacing and heading loses its
 * rhythm, so every block on every page goes through this: a short label, a
 * heading, an optional standfirst, then the content, all on the same left
 * edge.
 *
 * The heading is plain server-rendered text. It used to be revealed word by
 * word by an animation library; that is gone, along with the library, because
 * a heading that is already in the HTML has nothing to wait for.
 */
export function Section({
  id,
  header,
  children,
  width = 'reading',
  labelledBy,
  headingLevel = 2,
}: {
  id?: string
  header?: SectionHeader
  children: ReactNode
  /** 'reading' is the text column; 'wide' is for media and grids. */
  width?: 'reading' | 'wide'
  /** Overrides the generated heading id for aria-labelledby. */
  labelledBy?: string
  /** 2 inside a page that already has an h1; 1 when the section IS the page. */
  headingLevel?: 1 | 2
}) {
  const headingId = labelledBy ?? (id ? `${id}-heading` : undefined)
  const hasHeading = Boolean(header?.heading)
  const Heading = headingLevel === 1 ? 'h1' : 'h2'

  return (
    <section
      id={id}
      className="k-section"
      aria-labelledby={hasHeading ? headingId : undefined}
      aria-label={!hasHeading && id ? id : undefined}
    >
      <div className="k-shell">
        <div className={width === 'reading' ? 'k-reading' : undefined}>
          {(header?.eyebrow || header?.heading || header?.standfirst) && (
            <header className="k-section-head">
              {header.eyebrow && <p className="k-eyebrow">{header.eyebrow}</p>}
              {header.heading && (
                <Heading id={headingId} className="k-section-title">
                  {header.heading}
                </Heading>
              )}
              {header.standfirst && <p className="k-body">{header.standfirst}</p>}
            </header>
          )}
          {children}
        </div>
      </div>
    </section>
  )
}

/**
 * The empty state for a block whose content layer has no entries.
 *
 * An enabled section with no content says so plainly, in the secondary text
 * colour, rather than vanishing or being padded with invented entries.
 */
export function EmptyNotice({ children }: { children: ReactNode }) {
  return (
    <p
      className="k-body"
      style={{
        color: 'var(--k-text-secondary)',
        borderTop: 'var(--k-thin-width) solid var(--k-divider)',
        paddingTop: 'var(--k-space-lg)',
        margin: 0,
      }}
    >
      {children}
    </p>
  )
}
