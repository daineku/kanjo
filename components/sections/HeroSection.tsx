import Image from 'next/image'
import Link from 'next/link'
import type { CSSProperties } from 'react'

import { HeroStill } from '@/components/kanjo/HeroStill'
import { HeroVideo } from '@/components/kanjo/HeroVideo'
import { GAME_NAME, GAME_PATH, SITE_NAME } from '@/lib/brand'
import type { HeroConfig } from '@/lib/content/types'
import { MOBILE_HERO_MEDIA_QUERY, MOBILE_HERO_VIDEO } from '@/lib/media/mobileHeroVideo'
import { STORE_TITLE } from '@/lib/store/brand'

/**
 * The homepage's first screen: the photograph, then what LAPFIRE is.
 *
 * ── THE MEDIA IS THE EXISTING MEDIA ─────────────────────────────────────────
 *
 * The background comes from the hero block in the content document, exactly as
 * before: the wide still on a desktop, and on a phone the project's own
 * footage of the Civic on the highway at night (lib/media/mobileHeroVideo.ts).
 * Nothing about how it loads has changed:
 *
 *   - the still is server-rendered, `priority`, and is the first paint
 *   - one <picture> picks the desktop still or the footage's first frame, so
 *     only one of them is requested
 *   - the loop is requested after `load`, below the breakpoint only, muted,
 *     inline, and never under prefers-reduced-motion
 *
 * No loader, no intro, no entrance animation: the copy below is in the HTML
 * and visible in the first frame.
 *
 * ── THE COPY IS THE SITE'S, AND IT IS IN CODE ───────────────────────────────
 *
 * The stored hero block's title, subtitle and description describe the GAME -
 * they were written when this page was the game's - and they now open the
 * game's own page (components/sections/GameIntro.tsx). What is said here is
 * one sentence about what LAPFIRE Motorsport is, built only from things that
 * exist: the real Civic build and the simulator in development. The store is
 * named only when the store is on and has real products to show.
 */
export function HeroSection({
  config,
  partsOpen,
}: {
  config: HeroConfig | undefined
  /** True when the store is enabled AND holds at least one real product. */
  partsOpen: boolean
}) {
  const background = config?.background ?? { kind: 'none' as const, treatment: 'dim' as const }

  const videoSources = [...(background.videoSources ?? []), background.videoSrc]
    .filter((source): source is string => Boolean(source?.trim()))
    .filter((source, index, all) => all.indexOf(source) === index)

  // 'video' with no source is a misconfiguration, not a state.
  const hasMedia =
    (background.kind === 'image' && Boolean(background.image)) ||
    (background.kind === 'video' && videoSources.length > 0)

  // The phone footage applies whenever there is a desktop still and the
  // content has not configured a phone still of its own.
  const mobileVideo =
    background.kind === 'image' && background.image && !background.mobileImage ? MOBILE_HERO_VIDEO : undefined

  return (
    <section
      className="k-hero"
      data-media={hasMedia}
      data-mobile-video={mobileVideo ? 'true' : undefined}
      aria-labelledby="hero-title"
    >
      <div
        className="k-hero-media"
        aria-hidden="true"
        style={
          {
            '--k-hero-object-position': background.objectPosition ?? 'center',
            '--k-hero-object-position-mobile':
              mobileVideo?.objectPosition ?? background.mobileObjectPosition ?? background.objectPosition ?? 'center',
          } as CSSProperties
        }
      >
        {background.kind === 'image' &&
          background.image &&
          (mobileVideo ? (
            <>
              <HeroStill desktop={background.image} mobile={mobileVideo.poster} quality={82} />
              <HeroVideo sources={mobileVideo.sources} media={MOBILE_HERO_MEDIA_QUERY} />
            </>
          ) : (
            <>
              <Image
                className={background.mobileImage ? 'k-hero-img k-hero-img--desktop' : 'k-hero-img'}
                src={background.image.src}
                alt=""
                fill
                priority
                sizes="100vw"
                quality={82}
              />
              {background.mobileImage && (
                <Image
                  className="k-hero-img k-hero-img--mobile"
                  src={background.mobileImage.src}
                  alt=""
                  fill
                  priority
                  sizes="100vw"
                />
              )}
            </>
          ))}

        {background.kind === 'video' && videoSources.length > 0 && (
          <>
            {background.poster && (
              <Image className="k-hero-img" src={background.poster.src} alt="" fill priority sizes="100vw" />
            )}
            <HeroVideo sources={videoSources} />
          </>
        )}
      </div>

      <div className="k-hero-treatment" data-mode={hasMedia ? 'dim' : 'transparent'} aria-hidden="true" />

      <div className="k-hero-ui">
        <div className="k-shell">
          <div className="k-hero-copy">
            <h1 id="hero-title" className="k-hero-title">
              {SITE_NAME}
            </h1>
            <p className="k-hero-intro">
              Japanese car culture, built for real: a Honda Civic build
              {partsOpen ? `, parts through ${STORE_TITLE}` : ''} and {GAME_NAME}, a driving simulator in development.
            </p>
            <ul className="k-hero-cta">
              {partsOpen && (
                <li>
                  <Link href="/parts" prefetch={false} className="k-button">
                    Shop parts
                  </Link>
                </li>
              )}
              <li>
                <Link href={GAME_PATH} prefetch={false} className={partsOpen ? 'k-button k-button--ghost' : 'k-button'}>
                  {GAME_NAME}
                </Link>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </section>
  )
}
