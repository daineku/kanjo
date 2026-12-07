/**
 * The site's identity, in ONE place, in code.
 *
 * ── THREE NAMES, THREE JOBS ─────────────────────────────────────────────────
 *
 *   LAPFIRE Motorsport   the website and the umbrella brand
 *   LAPFIRE Parts        the store section            (lib/store/brand.ts)
 *   The Kanjo            the racing game, a project within the brand
 *
 * ── WHY THIS IS CODE AND NOT CONTENT ────────────────────────────────────────
 *
 * The site's settings document lives in a Supabase project that is shared
 * with another site and is not edited as part of a deployment. Its `title`,
 * `seo.title` and `seo.titleTemplate` still say THE KANJO, and they will keep
 * saying it until somebody edits that row. If the page titles, the header and
 * the structured data read those fields, a stale row would rename the site
 * back.
 *
 * So the brand is stated here and the stored fields are read as what they now
 * are: the GAME's name, description and channels. Nothing in the stored
 * document has to change for the new identity to hold, and nothing in it can
 * undo it.
 *
 * Plain constants rather than environment variables, for the same reason as
 * the store's names: client components need them, and a public name is not a
 * per-deployment secret.
 */

/** The website and primary brand, in running text and metadata. */
export const SITE_NAME = 'LAPFIRE Motorsport'

/** The short form, where the full name is already established on the page. */
export const SITE_SHORT_NAME = 'LAPFIRE'

/** The racing game. Its name does not change. */
export const GAME_NAME = 'The Kanjo'

/** The game's own page. */
export const GAME_PATH = '/the-kanjo'

/**
 * What the site is, stated once. Every clause is something that exists today:
 * a real Honda Civic build documented on the project's channels, and a driving
 * simulator that is in development. The store is NOT mentioned here, because
 * this sentence is published whether or not the store is switched on.
 */
export const SITE_DESCRIPTION =
  'LAPFIRE Motorsport is an independent automotive project built around Japanese car culture: a real Honda Civic build, and The Kanjo, a driving simulator in development.'

/** The homepage title. Page titles elsewhere use the template below. */
export const SITE_TITLE = 'LAPFIRE Motorsport - Japanese Car Culture, Honda Civic Builds and The Kanjo'

/** `%s | LAPFIRE Motorsport`: the page first, the brand once. */
export const SITE_TITLE_TEMPLATE = `%s | ${SITE_NAME}`

/**
 * The approved wordmark, derived from IMAGES/LAPFIRE Motorsport Wordmark.png by
 * scripts/prepare-lapfire-assets.mjs. White letters with a black key line on a
 * transparent ground: it reads on the site's dark surfaces as supplied, and
 * the key line keeps it legible on a light one.
 */
export const WORDMARK = {
  src: '/media/brand/lapfire-wordmark.png',
  width: 1600,
  height: 213,
  alt: SITE_NAME,
} as const

/** The default social preview: the wordmark over the existing hero photograph. */
export const SOCIAL_IMAGE = {
  src: '/media/og/lapfire-og.jpg',
  width: 1200,
  height: 630,
  alt: 'LAPFIRE wordmark over modified Honda Civics on an elevated expressway at night',
} as const
