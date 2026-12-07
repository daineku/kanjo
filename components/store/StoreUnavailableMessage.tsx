import Link from 'next/link'

import { STORE_TITLE } from '@/lib/store/brand'

/**
 * The words shown when the store's backend cannot be reached.
 *
 * In a file of its own, with no server-only import, because the store's error
 * boundary (app/(store)/error.tsx) is a client component and renders it.
 */
export function StoreUnavailableMessage() {
  return (
    <section className="k-store-section" aria-labelledby="store-unavailable-heading">
      <div className="k-shell">
        <header className="k-store-section-head">
          <div>
            <p className="k-eyebrow">{STORE_TITLE}</p>
            <h1 id="store-unavailable-heading" className="k-section-title">
              The catalogue is temporarily unavailable
            </h1>
            <div className="k-body k-store-standfirst">
              <p>The parts catalogue could not be loaded just now. Please try again in a few minutes.</p>
            </div>
          </div>
        </header>
        <p>
          <Link href="/" prefetch={false} className="k-store-button k-store-button--quiet">
            Back to the homepage
          </Link>
        </p>
      </div>
    </section>
  )
}
