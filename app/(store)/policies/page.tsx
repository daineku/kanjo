import type { Metadata } from 'next'
import Link from 'next/link'

import { StoreSection, StoreUnavailable } from '@/components/store/StoreChrome'
import { storePageMetadata } from '@/lib/seo/store'
import { getStorePages } from '@/lib/store/client'
import { loadStorePage } from '@/lib/store/page'
import { STORE_TITLE } from '@/lib/store/brand'

export async function generateMetadata(): Promise<Metadata> {
  const { settings } = await loadStorePage()
  const pages = await getStorePages()
  return storePageMetadata(settings, {
    // Drafts awaiting the merchant's sign-off are shown, marked as drafts, and
    // kept out of search until at least one policy is approved.
    noIndex: !pages || !pages.some((page) => page.legalReviewed),
    title: `Store policies`,
    description: `Terms of sale, shipping, returns and privacy for ${STORE_TITLE}.`,
    path: '/policies',
  })
}

export default async function PoliciesIndex() {
  await loadStorePage()
  const pages = await getStorePages()
  if (!pages) return <StoreUnavailable />
  return (
    <StoreSection id="policies" level={1} eyebrow={STORE_TITLE} heading="Store policies">
      {pages.length === 0 ? (
        <p className="k-body">Store policies are being prepared.</p>
      ) : (
        <ul className="k-store-policy-list">
          {pages.map((page) => (
            <li key={page.slug}>
              <Link href={`/policies/${page.slug}`} prefetch={false} className="k-store-category">
                <span className="k-item-title">{page.title}</span>
                {!page.legalReviewed && <span className="k-small k-store-sample">Draft - not approved</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </StoreSection>
  )
}
