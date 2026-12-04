# Transactional email

Code: `cms/src/email/`. **Off until configured.** With no complete
configuration nothing is sent, nothing is queued, and turning it on later does
not send a backlog.

## What is sent

| Email | To | When | Dedupe key |
|---|---|---|---|
| Order confirmed | Customer | A signed payment event marks the order paid | `order_confirmation:<ref>` |
| Order received — awaiting payment | Customer | A delayed payment method (bank transfer and similar) is pending | `order_confirmation:<ref>` |
| Payment received | Customer | That delayed payment later clears | `payment_confirmation:<ref>` |
| Your order has shipped | Customer | Status moves to *shipped*; carrier, tracking number and link | `shipping_notification:<ref>` |
| Refund issued / order refunded | Customer | A refund **succeeds** (admin or processor dashboard) | `refund_confirmation:<ref>:<refund>` |
| Store alert | Staff (`EMAIL_ADMIN_TO`) | Payment failed; amount, mode or provider mismatch; stock conflict; dispute; refund failed | `admin_alert:<kind>:<event>:<to>` |

Rules that hold for all of them:

- **Starting a checkout sends nothing.** Customer email goes only to the
  address on an order a processor has confirmed, so the form cannot be used to
  mail strangers.
- **Exactly one per event.** The log row is inserted before the provider is
  called and its key is unique in the database; a redelivered webhook stops at
  the insert.
- **An email can never break an order.** Failures are caught, recorded in the
  Email log, and retried every 10 minutes up to 5 attempts. A permanent error
  (bad address, unverified sender) is marked *abandoned* immediately.
- **Web orders only.** Marketplace customers are the marketplace's to contact.
- **Test orders** are prefixed `[TEST]` and say no payment was taken.
- **Facts only.** No delivery dates, no customs predictions, no legal entity —
  the emails link to the order page and state DAP/DDP as recorded on the order.
- **Staff alerts carry no customer details**: an order reference and what went
  wrong.
- Customer emails include an order link that opens the order without typing
  the email address, and from which a Verified Purchase review can be started
  ([SECURITY.md](SECURITY.md) §1).
- The rendered body is deleted from the log once delivered.

## Switching it on

| Variable | Value |
|---|---|
| `EMAIL_PROVIDER` | `resend` or `postmark` |
| `EMAIL_API_KEY` | The provider's API key (server token) |
| `EMAIL_FROM` | `LAPFIRE Parts <orders@<store-domain>>` — the domain must be verified with the provider (SPF, DKIM) |
| `EMAIL_REPLY_TO` | Optional |
| `EMAIL_ADMIN_TO` | Optional, comma-separated. Empty: alerts are not emailed |

All of provider, key and sender must be valid or email stays off; the boot log
says which is missing. Set **Support email** in Store settings to show it in
the footer of customer emails.

Both providers have a free tier that covers a new store. Adding another is one
function in `providers.ts`.

## Verification status

| | Status |
|---|---|
| Templates, escaping, header-injection guards | Unit-tested |
| Triggering, once-only delivery, retry, abandon, disabled state | End-to-end tested on SQLite and PostgreSQL with the in-memory provider |
| Resend and Postmark request shapes | Tested against a stubbed `fetch` only |
| **A real email through a real provider** | **Not done** — needs credentials and a verified sending domain. First task on staging |

## Where to look

Content Manager → **Email log**: one row per email with status
(`sent` / `failed` / `abandoned`), attempts and the provider's error. The log is
written by the system and cannot be edited.
