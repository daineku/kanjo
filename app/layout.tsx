import type { Metadata } from 'next'

import './globals.css'
import './production-tuning.css'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { SiteHeader } from '@/components/layout/SiteHeader'
import { resolveContentSource } from '@/lib/content/source'
import { buildRootMetadata } from '@/lib/seo/metadata'

/**
 * The root layout: the header, the page, the footer.
 *
 * All three are rendered on the SERVER from the content source and the brand
 * module, so the wordmark, the navigation and the footer are in the initial
 * HTML - a crawler and a first paint both see the finished page.
 *
 * ── ONE HEADER, ON EVERY PAGE ───────────────────────────────────────────────
 *
 * The header used to belong to the reading routes only, and the homepage was a
 * headerless title screen with a fixed rail of channel links in its corner.
 * LAPFIRE is a site with several destinations - the store, the game, the
 * updates - so the wordmark and the navigation are now the same on all of
 * them. The channel links moved to the footer; nothing floats over the page.
 *
 * ── NO LOADER ───────────────────────────────────────────────────────────────
 *
 * There is no loader, splash or intro. The server-rendered page is the first
 * screen. The loader's settings remain in the content model so that stored
 * content keeps validating, but nothing on the public site reads them.
 *
 * ── ONE WEBFONT ─────────────────────────────────────────────────────────────
 *
 * Headings use Big Shoulders Display, preloaded below. Body text and labels
 * use the platform's own sans-serif, which costs no request.
 */

export async function generateMetadata(): Promise<Metadata> {
  const source = await resolveContentSource()
  const settings = await source.getSiteSettings()
  return buildRootMetadata(settings)
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const source = await resolveContentSource()
  const settings = await source.getSiteSettings()

  return (
    <html lang="en">
      <head>
        <link
          rel="preload"
          href="/fonts/BigShouldersDisplay-VF.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
      </head>
      <body>
        <a className="k-skip-link" href="#main">
          Skip to content
        </a>

        <div id="app-root">
          <SiteHeader settings={settings} />
          <main id="main">{children}</main>
          <SiteFooter settings={settings} />
        </div>
      </body>
    </html>
  )
}
