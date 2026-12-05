import type { Metadata } from 'next'

import { CartView } from '@/components/store/CartView'
import { StoreSection, StoreUnavailable } from '@/components/store/StoreChrome'
import { PRIVATE_ROBOTS, STORE_NAME } from '@/lib/seo/store'
import { loadStorePage } from '@/lib/store/page'
import { STORE_TITLE } from '@/lib/store/brand'

export const metadata: Metadata = { title: { absolute: `Cart | ${STORE_TITLE}` }, robots: PRIVATE_ROBOTS }

export default async function CartPage() {
  const { catalog } = await loadStorePage()
  if (!catalog) return <StoreUnavailable />
  return (
    <StoreSection id="cart" level={1} eyebrow={STORE_NAME} heading="CART">
      <CartView settings={catalog.settings} />
    </StoreSection>
  )
}
