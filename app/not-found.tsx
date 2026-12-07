import type { Metadata } from 'next'
import Link from 'next/link'

import { Section } from '@/components/kanjo/Section'

/**
 * 404.
 *
 * Next answers this page with a real 404 status, and it is marked noindex, so
 * a wrong address is never a soft 404. It uses the same section wrapper and
 * type roles as every other page, so it still looks like the site.
 */
export const metadata: Metadata = {
  title: 'Page not found',
  robots: { index: false, follow: true },
}

export default function NotFound() {
  return (
    <Section
      headingLevel={1}
      header={{
        eyebrow: 'Error 404',
        heading: 'Page not found',
        standfirst: 'That address does not exist on this site.',
      }}
      labelledBy="notfound-heading"
    >
      <p className="k-notfound-action">
        <Link className="k-button k-button--ghost" href="/" prefetch={false}>
          Back to the homepage
        </Link>
      </p>
    </Section>
  )
}
