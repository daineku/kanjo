import type { Metadata } from 'next'

import { CheckoutReturn } from '@/components/store/CheckoutReturn'
import { StoreSection } from '@/components/store/StoreChrome'
import { PRIVATE_ROBOTS, STORE_NAME } from '@/lib/seo/store'
import { loadStorePage } from '@/lib/store/page'
import { STORE_TITLE } from '@/lib/store/brand'

export const metadata: Metadata = { title: { absolute: `Order received | ${STORE_TITLE}` }, robots: PRIVATE_ROBOTS }

export default async function CheckoutSuccessPage() {
  await loadStorePage()
  return (
    <StoreSection id="checkout-success" level={1} eyebrow={STORE_NAME} heading="ORDER RECEIVED">
      <CheckoutReturn outcome="success" />
    </StoreSection>
  )
}
