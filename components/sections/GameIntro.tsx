import Image from 'next/image'
import Link from 'next/link'

import { LocalizedInlineCopy } from '@/components/i18n/LocalizedHomeCopy'
import { GAME_NAME, GAME_PATH } from '@/lib/brand'
import { isPlaceholder } from '@/lib/content/placeholder'
import type { HeroConfig, LinkBlock, SiteSettings } from '@/lib/content/types'

/**
 * The Kanjo, introduced - on the homepage as one block among others, and on
 * the game's own page as its opening.
 *
 * EVERY WORD COMES FROM THE CONTENT DOCUMENT. The name, the mark, the tagline
 * and the description are the hero block's own fields, written by the owner
 * for the game. This component adds nothing to them: a field that is blank or
 * still a placeholder is simply absent.
 *
 * WHAT IT DOES NOT SAY. There is no release date, platform, price or store
 * link here unless the content supplies one that is marked available. An
 * action whose destination does not exist yet is not drawn at all - a greyed
 * "wishlist" button is a call to action that goes nowhere.
 *
 * The status line is the stored status ("IN DEVELOPMENT"). It is shown so that
 * nobody reads the description as a product they can buy today.
 */
export function GameIntro({
  config,
  settings,
  links,
  variant,
}: {
  config: HeroConfig
  settings: SiteSettings
  links: LinkBlock[]
  /** 'page' is the game page's opening (an H1); 'home' is the homepage block (an H2). */
  variant: 'page' | 'home'
}) {
  const statusLabel = config.eyebrow === 'status' ? settings.status.label : config.eyebrow
  const status = isPlaceholder(statusLabel) ? undefined : statusLabel
  const subtitle = isPlaceholder(config.subtitle) ? undefined : config.subtitle
  const description = isPlaceholder(config.description) ? undefined : config.description
  const name = isPlaceholder(config.title) ? GAME_NAME : titleCase(config.title)

  // Only destinations that exist. See the header comment.
  const actions = config.actionIds
    .map((id) => links.find((link) => link.id === id))
    .filter((link): link is LinkBlock => Boolean(link && link.available && link.href?.trim()))

  const Heading = variant === 'page' ? 'h1' : 'h2'
  const headingId = variant === 'page' ? 'game-title' : 'game-block-title'

  return (
    <section className="k-section" aria-labelledby={headingId} id={variant === 'home' ? 'the-kanjo' : undefined}>
      <div className="k-shell">
        <div className={variant === 'page' ? 'k-game k-game--page' : 'k-game'}>
          {config.logo && (
            <Image
              className="k-game-mark"
              src={config.logo.src}
              // Decorative here: the name is the heading beside it.
              alt=""
              width={config.logo.width}
              height={config.logo.height}
              sizes="(max-width: 767px) 120px, 240px"
              priority={variant === 'page'}
            />
          )}
          <div>
            {status && <p className="k-eyebrow k-game-status">{status}</p>}
            <p className="k-eyebrow">{variant === 'page' ? 'Driving simulator' : 'The game'}</p>
            <Heading id={headingId} className="k-section-title" style={{ marginTop: 10 }}>
              {name}
            </Heading>
            {subtitle && <p className="k-nav-title k-game-tagline">{subtitle}</p>}
            {description && (
              <p className="k-body k-game-copy">
                {variant === 'page' ? (
                  <LocalizedInlineCopy copyKey="hero-description" english={description} />
                ) : (
                  description
                )}
              </p>
            )}
            {(variant === 'home' || actions.length > 0) && (
              <ul className="k-game-actions">
                {variant === 'home' && (
                  <li>
                    <Link href={GAME_PATH} prefetch={false} className="k-button k-button--ghost">
                      About {GAME_NAME}
                    </Link>
                  </li>
                )}
                {variant === 'page' &&
                  actions.map((action) => (
                    <li key={action.id}>
                      <a
                        className="k-button k-button--ghost"
                        href={action.href}
                        {...(action.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                      >
                        {action.label}
                      </a>
                    </li>
                  ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}

/** "THE KANJO" in the stored title is the game's name, set by the heading style. */
function titleCase(value: string): string {
  const trimmed = value.trim()
  if (trimmed !== trimmed.toUpperCase()) return trimmed
  return trimmed
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}
