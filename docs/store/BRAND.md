# LAPFIRE naming

## 0. The site brand

Since the frontend refinement the whole site is **LAPFIRE Motorsport**. Its
name, title template, default description, wordmark and social image are
constants in `lib/brand.ts`. The content document's `title` and `seo` fields -
stored in the shared Supabase project and not edited by a deployment - still
name THE KANJO; they are read as the **game's** name and description and used
on `/the-kanjo`. The header and footer navigation are assembled in
`lib/store/nav.ts`. The sections below record the earlier, commerce-only pass.

# LAPFIRE naming in the commerce code

The parts business launches as **LAPFIRE Parts**. *The Kanjo* remains the name
of the racing game. This pass covered the commerce implementation only: the
game's pages, the site title, the domain and DNS were not touched.

Nothing was renamed by search-and-replace. Each reference was classified first.

## 1. Public naming — changed

| What a person sees | Where it is set |
|---|---|
| Store name on every store page, the homepage promo, eyebrows | `lib/store/brand.ts` (`STORE_NAME`, `STORE_BRAND`, `STORE_TITLE`) |
| Store page titles, `og:site_name`, `OnlineStore` structured data | `lib/seo/store.tsx` — store pages no longer inherit the game's title template |
| "Made to order by…", review replies, custom builds heading | Same constants |
| Payment description in the merchant's dashboard and receipts | `STORE_NAME` on the CMS (default `LAPFIRE Parts`) |
| Customer and staff emails | `STORE_NAME` on the CMS |
| Seeded policy drafts | `STORE_NAME` at first boot (afterwards they are content, edited in the admin) |
| Admin section name | "Store Ops" |
| **New** order references | `ORDER_REFERENCE_PREFIX`, default `LF` → `LF-7F3K9Q2M` |

## 2. Domains — configuration only

No hostname is written in commerce code. Every address is an environment
variable: `STOREFRONT_ORIGIN`, `PUBLIC_URL`, `STOREFRONT_REVALIDATE_URL`,
`R2_PUBLIC_BASE_URL`, `TIKTOK_CALLBACK_BASE_URL`, and on the website
`NEXT_PUBLIC_SITE_URL`, `STORE_CMS_URL`, `STORE_MEDIA_URL`.

URLs that third parties store are brand-neutral:

| Registered with | URL |
|---|---|
| Stripe | `<PUBLIC_URL>/api/storefront/payments/webhook/stripe` |
| TikTok Shop | `<PUBLIC_URL>/api/integrations/tiktok/oauth/callback` |
| TikTok Shop | `<PUBLIC_URL>/api/integrations/tiktok/webhook` |

The TikTok admin page shows the full URLs from configuration. The older
`/api/kanjo-ops/tiktok/…` paths still answer.

## 3. Internal identifiers — deliberately unchanged

Nobody outside the code sees these, and renaming them buys nothing:

| Identifier | Why it stays |
|---|---|
| Admin plugin id `kanjo-ops`, permission actions `plugin::kanjo-ops.*`, role code `kanjo-fulfillment-partner` | Stored in the admin's permission tables; a rename is a data migration for no visible change |
| Browser storage keys `kanjo.cart.v1`, `kanjo.orders.v1`, event `kanjo:cart` | Renaming would empty carts and forget order tokens |
| `strapi.kanjo` handle, `components/kanjo/`, CSS prefix `k-` | Code structure |
| HMAC labels `kanjo-tiktok-state:`, `kanjo-compare`; temp-dir prefix | Internal constants |
| CSV column alias `kanjo_sku` | Accepted alongside `sku`; removing it breaks existing sheets |
| Package names `thekanjo-com`, `thekanjo-cms` | Not published |

Environment flags were given neutral names; **the old names are still read**:

| New | Old (still works) |
|---|---|
| `STORE_ALLOW_TEST_PAYMENTS` | `KANJO_ALLOW_TEST_PAYMENTS` |
| `STORE_ALLOW_SAMPLE_CATALOG` | `KANJO_ALLOW_SAMPLE_CATALOG` |
| `STORE_SKIP_BOOTSTRAP_SEED` | `KANJO_SKIP_BOOTSTRAP_SEED` |
| header `x-store-client-ip` | `x-kanjo-client-ip` |

## 4. Product and historical names — unchanged

- The category **The Kanjo Merchandise** — merchandise of the game, which keeps
  its name. Editable in the admin.
- The sample "Kanjo Loop Sticker Pack" (development data, never served in
  production).
- Any order created with another prefix. References are opaque strings: an old
  `KJ-…` order resolves exactly as before (tested).

## 5. Outside this pass

The site header wordmark, homepage, legal pages, site-wide metadata and the
domain belong to the wider migration (`docs/LAPFIRE_MIGRATION_INVENTORY.md`).
Until that happens a store page shows the game's wordmark in the header and
LAPFIRE Parts as the store's own name. The header wordmark is content — it is
the site title, edited in `/admin` — not code.
