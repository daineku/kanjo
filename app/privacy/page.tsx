import type { Metadata } from 'next'

import { LegalPage } from '@/components/kanjo/LegalPage'
import { resolveContentSource } from '@/lib/content/source'
import { SITE_NAME } from '@/lib/brand'
import { buildPageMetadata } from '@/lib/seo/metadata'

/**
 * /privacy — editable content, rendered as a reading page.
 *
 * The header is included when the reading routes have one, the same as
 * /updates: this is a document, not the title screen.
 */

export async function generateMetadata(): Promise<Metadata> {
  const source = await resolveContentSource()
  const settings = await source.getSiteSettings()
  return buildPageMetadata(settings, {
    title: settings.legal.privacy.title,
    description: `${settings.legal.privacy.title} for ${SITE_NAME}: what information this website processes when you visit it.`,
    path: '/privacy',
  })
}

export default async function PrivacyPage() {
  const source = await resolveContentSource()
  const settings = await source.getSiteSettings()
  return (
    <LegalPage id="privacy" document={settings.legal.privacy} />
  )
}
