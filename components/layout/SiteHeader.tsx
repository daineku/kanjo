import Image from 'next/image'
import Link from 'next/link'

import { CartLink } from '@/components/store/CartLink'
import { WORDMARK } from '@/lib/brand'
import type { SiteSettings } from '@/lib/content/types'
import { siteNav } from '@/lib/store/nav'
import { storeEnabled } from '@/lib/store/server'

import { HeaderNav } from './HeaderNav'

/**
 * The site header: the LAPFIRE wordmark and a compact navigation, on every
 * page.
 *
 * A server component. The wordmark and every link are in the initial HTML, so
 * a crawler sees the navigation and nothing waits for JavaScript. Only the
 * small HeaderNav is a client component, and only so it can mark the current
 * page.
 *
 * THE WORDMARK IS THE APPROVED FILE, UNMODIFIED. It is drawn at a fixed
 * height with `width: auto`, so its proportions are the source's at every
 * breakpoint. It is white with a black key line: on the site's dark ground it
 * reads as supplied, with no filter, outline or shadow added here.
 *
 * It is not the page's H1. The homepage's H1 is the site's name in text; every
 * other page's H1 is that page's own title.
 *
 * On the homepage the bar sits over the photograph (see ".k-header:has" in
 * production-tuning.css), so it takes no height from the first screen. It is
 * not sticky.
 */
export function SiteHeader({ settings }: { settings: SiteSettings }) {
  const store = storeEnabled()
  return (
    <header className="k-header" data-store={store || undefined}>
      <div className="k-shell k-header-bar">
        <Link href="/" prefetch={false} className="k-header-logo" aria-label={`${WORDMARK.alt} - home`}>
          <Image
            src={WORDMARK.src}
            alt=""
            width={WORDMARK.width}
            height={WORDMARK.height}
            sizes="170px"
            priority
          />
        </Link>
        <HeaderNav items={siteNav(settings, store)} />
        {store && <CartLink />}
      </div>
    </header>
  )
}
