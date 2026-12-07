'use client'

import { StoreUnavailableMessage } from '@/components/store/StoreUnavailableMessage'

/**
 * What a visitor sees when a store page could not be rendered - in practice,
 * when the commerce backend did not answer.
 *
 * The response carries a 5xx status, which is the point: a crawler treats it
 * as "try again later" and keeps the address, where a calm 200 page would have
 * read as the product having gone. The reason is in the server log, never on
 * the page.
 */
export default function StoreError({ reset }: { error: Error; reset: () => void }) {
  return (
    <>
      <StoreUnavailableMessage />
      <div className="k-shell">
        <p>
          <button type="button" className="k-store-button" onClick={reset}>
            Try again
          </button>
        </p>
      </div>
    </>
  )
}
