import { notFound } from 'next/navigation'

import { storeEnabled } from '@/lib/store/server'

import '../store.css'

/**
 * Every LAPFIRE Parts route.
 *
 * A route GROUP, so the URLs stay /parts, /cart, /checkout, /orders, /builds
 * and /policies while sharing one layout, one stylesheet and one switch.
 *
 * THE SWITCH: without a store backend configured (lib/store/config.ts) every
 * route under here is a 404 — the store's code can be deployed long before the
 * store exists, and nothing a visitor can reach changes.
 *
 * The header (with Parts and the cart in it) and the footer come from the
 * root layout, like every other page.
 */
export default function StoreLayout({ children }: { children: React.ReactNode }) {
  if (!storeEnabled()) notFound()
  return <div className="k-store">{children}</div>
}
