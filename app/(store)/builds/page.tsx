import type { Metadata } from 'next'

import { BuildInquiryForm } from '@/components/store/EnquiryForms'
import { Notice, StoreSection } from '@/components/store/StoreChrome'
import { storePageMetadata } from '@/lib/seo/store'
import { knownCountries } from '@/lib/store/countries'
import { realProducts } from '@/lib/store/filter'
import { loadStorePage } from '@/lib/store/page'
import { STORE_BRAND } from '@/lib/store/brand'

/**
 * /builds — custom vehicle projects, by enquiry and quotation only.
 *
 * Nothing here is for sale, and the page says so. It makes no promise about
 * import eligibility, registration or shipping cost to any country: those
 * depend on the vehicle and the destination's rules and are answered per
 * project, in writing, before anything is agreed.
 */

export async function generateMetadata(): Promise<Metadata> {
  const { settings, catalog } = await loadStorePage()
  return storePageMetadata(settings, {
    // An enquiry page for a store with nothing listed is not a search result.
    noIndex: !catalog || realProducts(catalog).length === 0,
    title: 'Custom Build Enquiries',
    description:
      'Custom build enquiries at LAPFIRE: tell us the car, the budget and how it will be used. Projects are discussed first and priced by written quotation.',
    path: '/builds',
  })
}

export default async function BuildsPage() {
  await loadStorePage()
  return (
    <>
      <section className="k-store-hero" aria-labelledby="builds-title">
        <div className="k-shell">
          <p className="k-eyebrow">{STORE_BRAND}</p>
          <h1 id="builds-title" className="k-hero-title k-store-hero-title">
            Custom builds
          </h1>
          <p className="k-body k-store-standfirst">
            Builds are taken on by enquiry. A project is discussed first and priced by written quotation; nothing is
            agreed before that.
          </p>
        </div>
      </section>
      <StoreSection
        id="how"
        heading="An enquiry, then a quotation"
        standfirst={
          <ol className="k-store-steps">
            <li>Tell us the chassis, the budget, how you will use the car and where it will live.</li>
            <li>We reply to discuss the project, and what is and is not realistic for your destination.</li>
            <li>If it makes sense for both sides, you receive a written quotation. Nothing is agreed before that.</li>
          </ol>
        }
      >
        <Notice tone="warning" title="Import and registration">
          <p>
            Whether a vehicle can be imported, registered and driven on the road depends on its age, its specification and
            the destination country&apos;s rules. We do not promise import eligibility, road registration or a shipping
            price until they have been checked for a specific car and destination.
          </p>
        </Notice>
      </StoreSection>

      <StoreSection id="enquire" heading="Send an enquiry">
        <BuildInquiryForm countries={knownCountries()} />
      </StoreSection>
    </>
  )
}
