import type { Metadata } from 'next'
import Link from 'next/link'

import { VehicleFields } from '@/components/store/CatalogBrowser'
import { ProductGrid } from '@/components/store/ProductCard'
import { Notice, SampleCatalogNotice, StoreSection, StoreUnavailable } from '@/components/store/StoreChrome'
import { OnlineStoreStructuredData, storePageMetadata } from '@/lib/seo/store'
import { STORE_TITLE } from '@/lib/store/brand'
import { childCategories, realProducts } from '@/lib/store/filter'
import { loadStorePage } from '@/lib/store/page'
import type { ProductSummary } from '@/lib/store/types'

/**
 * The store's landing page: a catalogue, not a campaign.
 *
 * The first screen is the store's name, a search box and the ways into the
 * catalogue; products start directly below. Every section is conditional on
 * real data:
 *
 *   FEATURED      only products the merchant has marked featured
 *   BY VEHICLE    only when vehicles are recorded
 *   CATEGORIES    only categories that hold products
 *   NEW           the newest listings by their real publication date, and only
 *                 the ones not already shown above
 *
 * WHAT THIS PAGE DOES NOT SAY. Nothing about where the store ships, where
 * parts come from or how fast they arrive. Those are properties of the
 * shipping configuration and of each product, and they are stated where that
 * data is: on the product page and in the cart. The status notices below read
 * the store's live settings - whether ordering is open, whether payments are
 * in test mode, whether any destination is configured - and say exactly that.
 *
 * The page is not indexed while the catalogue holds no real product.
 */

const DESCRIPTION = `${STORE_TITLE}: parts for Honda Civic and other Japanese cars. Each listing states its condition, its provenance and the vehicles it has a recorded fitment for.`

export const revalidate = 300

export async function generateMetadata(): Promise<Metadata> {
  const { settings, catalog } = await loadStorePage()
  return storePageMetadata(settings, {
    title: `${STORE_TITLE} - Parts for Honda Civic and Japanese Cars`,
    description: DESCRIPTION,
    path: '/parts',
    noIndex: !catalog || realProducts(catalog).length === 0,
  })
}

const newest = (products: ProductSummary[]) =>
  [...products].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))

export default async function PartsHome() {
  const { settings, catalog } = await loadStorePage()
  if (!catalog) return <StoreUnavailable />

  const products = catalog.products
  const hasReal = realProducts(catalog).length > 0
  const featured = newest(products.filter((product) => product.featured)).slice(0, 8)
  const shown = new Set(featured.map((product) => product.slug))
  const arrivals = newest(products.filter((product) => !shown.has(product.slug))).slice(0, 8)
  const topCategories = childCategories(catalog.categories).filter((category) => category.productCount > 0)
  const { checkoutEnabled, paymentTestMode, shippingCountries } = catalog.settings

  return (
    <>
      {hasReal && <OnlineStoreStructuredData settings={settings} description={DESCRIPTION} />}

      <section className="k-store-hero" aria-labelledby="parts-title">
        <div className="k-shell">
          <p className="k-eyebrow">Store</p>
          <h1 id="parts-title" className="k-hero-title k-store-hero-title">
            {STORE_TITLE}
          </h1>
          <form method="get" action="/parts/search" className="k-store-hero-search" role="search">
            <label className="k-store-field k-store-field--wide">
              <span className="k-visually-hidden">Search parts</span>
              <input type="search" name="q" placeholder="Search by part, brand or SKU" maxLength={80} />
            </label>
            <button type="submit" className="k-store-button">
              Search
            </button>
          </form>
          {topCategories.length > 0 && (
            <nav aria-label="Categories">
              <ul className="k-store-quicknav">
                {topCategories.map((category) => (
                  <li key={category.slug}>
                    <Link href={`/parts/category/${category.slug}`} prefetch={false}>
                      {category.name}
                    </Link>
                  </li>
                ))}
                <li>
                  <Link href="/parts/search" prefetch={false}>
                    All parts
                  </Link>
                </li>
              </ul>
            </nav>
          )}
        </div>
      </section>

      {catalog.settings.sampleCatalog && <SampleCatalogNotice />}

      {products.length > 0 && !checkoutEnabled && (
        <div className="k-shell">
          <Notice title="Online ordering is not open yet">
            <p>
              {catalog.settings.checkoutDisabledMessage ??
                'You can browse the catalogue and send an enquiry. Payment is not available yet.'}
            </p>
          </Notice>
        </div>
      )}
      {products.length > 0 && checkoutEnabled && paymentTestMode && (
        <div className="k-shell">
          <Notice tone="warning" title="Test mode">
            <p>Payments on this site are simulated. No real order is taken and nothing will be shipped.</p>
          </Notice>
        </div>
      )}

      {products.length === 0 && (
        <StoreSection id="empty" heading="No parts are listed yet">
          <div className="k-store-status">
            <p>The catalogue is empty at the moment. Nothing is for sale here until parts are listed.</p>
          </div>
        </StoreSection>
      )}

      {featured.length > 0 && (
        <StoreSection id="featured" heading="Featured">
          <ProductGrid products={featured} priorityCount={2} />
        </StoreSection>
      )}

      {arrivals.length > 0 && (
        <StoreSection
          id="new"
          heading={featured.length > 0 ? 'New listings' : 'Latest listings'}
          action={{ label: 'All parts', href: '/parts/search' }}
        >
          <ProductGrid products={arrivals} priorityCount={featured.length > 0 ? 0 : 2} />
        </StoreSection>
      )}

      {products.length > 0 && catalog.vehicles.length > 0 && (
        <StoreSection
          id="vehicle"
          heading="Find parts for your car"
          standfirst={<p>Choose a vehicle to see the parts that have a recorded fitment for it.</p>}
        >
          <form method="get" action="/parts/search" className="k-store-vehicle-form">
            <VehicleFields vehicles={catalog.vehicles} query={{}} />
            <button type="submit" className="k-store-button">
              Show parts
            </button>
          </form>
        </StoreSection>
      )}

      {topCategories.length > 0 && (
        <StoreSection id="categories" heading="Categories">
          <ul className="k-store-categories">
            {topCategories.map((category) => (
              <li key={category.slug}>
                <Link href={`/parts/category/${category.slug}`} prefetch={false} className="k-store-category">
                  <span className="k-item-title">{category.name}</span>
                  <span className="k-small">
                    {category.productCount} {category.productCount === 1 ? 'part' : 'parts'}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </StoreSection>
      )}

      <StoreSection id="services" heading="Enquiries">
        <div className="k-store-services">
          <div className="k-store-service">
            <h3 className="k-item-title">Part requests</h3>
            <p>
              Looking for a part that is not listed? Tell us the car and the part. A request is free and is not an
              order.
            </p>
            <Link href="/parts/sourcing" prefetch={false} className="k-store-button k-store-button--quiet">
              Request a part
            </Link>
          </div>
          <div className="k-store-service">
            <h3 className="k-item-title">Custom builds</h3>
            <p>Builds are discussed by enquiry and priced by written quotation. Nothing is agreed before that.</p>
            <Link href="/builds" prefetch={false} className="k-store-button k-store-button--quiet">
              Build enquiries
            </Link>
          </div>
        </div>
        <p className="k-small k-store-fineprint" style={{ marginTop: 'var(--k-space-lg)' }}>
          {shippingCountries.length > 0
            ? `Shipping is currently set up for ${shippingCountries.length} ${shippingCountries.length === 1 ? 'country' : 'countries'}. Rates are quoted in the cart; import duties and taxes may apply.`
            : 'No shipping destination has been confirmed yet, so shipping cannot be quoted online.'}
        </p>
      </StoreSection>
    </>
  )
}
