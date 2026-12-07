'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

import type { NavItem } from '@/lib/content/types'

/**
 * The navigation links, and the only client component in the header.
 *
 * It exists to read `usePathname()` so the current page is marked with
 * `aria-current`. It is still server-rendered into the initial HTML.
 */
export function HeaderNav({ items }: { items: NavItem[] }) {
  const pathname = usePathname()
  if (items.length === 0) return null

  return (
    <nav className="k-header-nav" aria-label="Primary">
      <ul>
        {items.map((item) => (
          <li key={`${item.label}-${item.href}`}>
            {item.external ? (
              <a href={item.href} target="_blank" rel="noopener noreferrer">
                {item.label}
              </a>
            ) : (
              <Link href={item.href} prefetch={false} aria-current={isActive(item.href, pathname) ? 'page' : undefined}>
                {item.label}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </nav>
  )
}

/**
 * Whether a nav href is the current page. A fragment link is never "current":
 * it is a jump inside the page the visitor is already on.
 */
export function isActive(href: string, pathname: string): boolean {
  if (/^https?:/i.test(href)) return false
  if (href.includes('#')) return false
  const target = href.replace(/\/+$/, '') || '/'
  if (target === '/') return pathname === '/'
  return pathname === target || pathname.startsWith(`${target}/`)
}
