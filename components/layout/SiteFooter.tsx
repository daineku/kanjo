import Image from 'next/image'
import Link from 'next/link'

import { GAME_NAME, SITE_DESCRIPTION, SITE_NAME, WORDMARK } from '@/lib/brand'
import { real } from '@/lib/content/placeholder'
import type { SiteSettings } from '@/lib/content/types'
import { footerNav } from '@/lib/store/nav'
import { storeEnabled } from '@/lib/store/server'

/**
 * The footer: the wordmark, one sentence, the site's pages and the channels.
 *
 * NOTHING HERE IS A CLAIM NOBODY MADE. The year and the site's name are a
 * notice, not a statement about a legal entity. The game's publisher is named
 * because the content states it, and it is named as the GAME's publisher - the
 * stored field says who publishes The Kanjo, not who owns this site. No
 * address, company number or contact detail is printed, because none has been
 * supplied.
 *
 * A channel with no URL is absent. The channels in the settings document are
 * the project's real accounts; one that is configured but empty (a store page
 * that does not exist yet) draws nothing rather than a dead link.
 *
 * The year is computed at render - build time on a prerendered page - so there
 * is no hydration mismatch and no client JavaScript.
 */
export function SiteFooter({ settings }: { settings: SiteSettings }) {
  const year = new Date().getFullYear()
  const links = footerNav(settings, storeEnabled())
  const channels = [...settings.social]
    .filter((link) => link.published !== false && link.url.trim() !== '')
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const publisherName = real(settings.publisher?.name)
  const publisherUrl = settings.publisher?.url?.trim()

  return (
    <footer className="k-footer">
      <div className="k-shell k-footer-grid">
        <div className="k-footer-brand">
          <Image
            className="k-footer-logo"
            src={WORDMARK.src}
            alt={WORDMARK.alt}
            width={WORDMARK.width}
            height={WORDMARK.height}
            sizes="190px"
          />
          <p className="k-footer-about">{SITE_DESCRIPTION}</p>
        </div>

        <nav aria-label="Footer">
          <p className="k-eyebrow k-footer-heading">Site</p>
          <ul className="k-footer-links">
            {links.map((link) => (
              <li key={`${link.label}-${link.href}`}>
                {link.external ? (
                  <a href={link.href} target="_blank" rel="noopener noreferrer">
                    {link.label}
                  </a>
                ) : (
                  <Link href={link.href} prefetch={false}>
                    {link.label}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </nav>

        {channels.length > 0 && (
          <nav aria-label="Channels">
            <p className="k-eyebrow k-footer-heading">Follow</p>
            <ul className="k-footer-links">
              {channels.map((link) => (
                <li key={link.id}>
                  <a href={link.url} target="_blank" rel="noopener noreferrer">
                    {channelLabel(link.label)}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </div>

      <div className="k-shell">
        <div className="k-footer-legal">
          <p>
            {year} {SITE_NAME}
          </p>
          {publisherName && publisherUrl && (
            <p>
              {GAME_NAME} is published by{' '}
              <a className="k-publisher-link" href={publisherUrl} target="_blank" rel="noopener noreferrer">
                {publisherName}
              </a>
            </p>
          )}
        </div>
      </div>
    </footer>
  )
}

const CHANNEL_NAMES: Record<string, string> = {
  TIKTOK: 'TikTok',
  YOUTUBE: 'YouTube',
  PATREON: 'Patreon',
  INSTAGRAM: 'Instagram',
  DISCORD: 'Discord',
  STEAM: 'Steam',
}

function channelLabel(label: string): string {
  return CHANNEL_NAMES[label.trim().toUpperCase()] ?? label
}
