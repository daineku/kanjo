import type { Metadata } from 'next'

import { SourcingForm } from '@/components/store/EnquiryForms'
import { Breadcrumbs, StoreSection } from '@/components/store/StoreChrome'
import { storePageMetadata } from '@/lib/seo/store'
import { STORE_TITLE } from '@/lib/store/brand'
import { knownCountries } from '@/lib/store/countries'
import { realProducts } from '@/lib/store/filter'
import { loadStorePage } from '@/lib/store/page'

/**
 * /parts/sourcing — the rare-parts request form.
 *
 * Works even when the catalogue cannot be loaded: it needs nothing from it.
 */

export async function generateMetadata(): Promise<Metadata> {
  const { settings, catalog } = await loadStorePage()
  return storePageMetadata(settings, {
    // An enquiry page for a store with nothing listed is not a search result.
    noIndex: !catalog || realProducts(catalog).length === 0,
    title: 'Request a Part',
    description:
      'Looking for a part that is not listed? Tell us the car and the part. A request is free, is not an order, and is answered with the condition, provenance and price of anything found.',
    path: '/parts/sourcing',
  })
}

export default async function SourcingPage() {
  const { settings } = await loadStorePage()
  return (
    <>
      <div className="k-shell">
        <Breadcrumbs
          settings={settings}
          crumbs={[
            { name: 'Parts', path: '/parts' },
            { name: 'Request a part', path: '/parts/sourcing' },
          ]}
        />
      </div>
      <StoreSection
        id="sourcing"
        level={1}
        eyebrow={STORE_TITLE}
        heading="Request a part"
        standfirst={
          <>
            <p>Looking for a part that is not in the catalogue? Tell us what you need and for which car.</p>
            <p>
              A request is free and is not an order. If we find the part we will reply with what it is, its condition,
              its provenance and a price, and you decide. We cannot promise that a part will be found.
            </p>
          </>
        }
      >
        <SourcingForm countries={knownCountries()} />
      </StoreSection>
    </>
  )
}
