import type { Metadata } from 'next'

import { CheckoutReturn } from '@/components/store/CheckoutReturn'
import { StoreSection } from '@/components/store/StoreChrome'
import { PRIVATE_ROBOTS } from '@/lib/seo/store'
import { loadStorePage } from '@/lib/store/page'
import { STORE_TITLE } from '@/lib/store/brand'

export const metadata: Metadata = { title: { absolute: `Payment cancelled | ${STORE_TITLE}` }, robots: PRIVATE_ROBOTS }

export default async function CheckoutCancelledPage() {
  await loadStorePage()
  return (
    <StoreSection id="checkout-cancelled" level={1} eyebrow={STORE_TITLE} heading="Payment not completed">
      <CheckoutReturn outcome="cancelled" />
    </StoreSection>
  )
}
