/**
 * The store's public name, in ONE place.
 *
 * The parts business trades as LAPFIRE Parts. The racing game keeps its own
 * name — The Kanjo — and this file has nothing to say about it: the site
 * title, the hero and the game's copy come from the content document, not
 * from here.
 *
 * Every store page, every store metadata title, the structured data and the
 * homepage promo read these constants, so the storefront never spells the
 * brand out by hand. Plain constants rather than environment variables on
 * purpose: they are needed by client components too, and a public name does
 * not belong in a `NEXT_PUBLIC_` variable that has to be remembered per
 * deployment.
 *
 * INTERNAL IDENTIFIERS ARE NOT BRAND. Storage keys, CSS classes, header names
 * and file paths that still say `kanjo` are not shown to anybody and are left
 * alone deliberately — see docs/store/BRAND.md.
 */

/** The umbrella brand, as set in display type. */
export const STORE_BRAND = 'LAPFIRE'

/** The store, as set in display type (headings, eyebrows, the nav promo). */
export const STORE_NAME = 'LAPFIRE PARTS'

/** The store, in running text and in metadata (titles, descriptions, JSON-LD). */
export const STORE_TITLE = 'LAPFIRE Parts'
