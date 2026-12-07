import Link from 'next/link'

import { STORE_TITLE } from '@/lib/store/brand'

/**
 * The homepage's way into the store.
 *
 * Rendered by the homepage ONLY when the store is switched on and the
 * catalogue holds at least one real (non-sample) published product - the page
 * makes that decision once and passes it to the hero as well, so the homepage
 * never advertises an empty shop or a development catalogue.
 *
 * It says what the store is and nothing about where it ships, how fast, or
 * from where: those depend on the shipping configuration and are stated on the
 * product and cart pages, from the configuration itself.
 */
export function PartsPromo() {
  return (
    <section className="k-section" aria-labelledby="parts-promo-heading">
      <div className="k-shell">
        <div className="k-entry">
          <div>
            <p className="k-eyebrow">Store</p>
            <h2 id="parts-promo-heading" className="k-section-title" style={{ marginTop: 10 }}>
              {STORE_TITLE}
            </h2>
            <p className="k-body">
              Parts for Honda Civic and other Japanese cars. Every listing states its condition, where it comes from
              and the vehicles it has a recorded fitment for.
            </p>
          </div>
          <Link href="/parts" prefetch={false} className="k-button">
            Browse parts
          </Link>
        </div>
      </div>
    </section>
  )
}
