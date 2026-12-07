import type { Metadata } from 'next'

import { LegalPage } from '@/components/kanjo/LegalPage'
import { resolveContentSource } from '@/lib/content/source'
import { SITE_NAME } from '@/lib/brand'
import { buildPageMetadata } from '@/lib/seo/metadata'

/**
 * /terms — editable content, rendered as a reading page.
 *
 * The header is included when the reading routes have one, the same as
 * /updates: this is a document, not the title screen.
 */

export async function generateMetadata(): Promise<Metadata> {
  const source = await resolveContentSource()
  const settings = await source.getSiteSettings()
  return buildPageMetadata(settings, {
    title: settings.legal.terms.title,
    description: `${settings.legal.terms.title} for ${SITE_NAME}: what this website does, and the terms it is offered on.`,
    path: '/terms',
  })
}

export default async function TermsPage() {
  const source = await resolveContentSource()
  const settings = await source.getSiteSettings()
  return (
    <LegalPage id="terms" document={settings.legal.terms} />
  )
}
