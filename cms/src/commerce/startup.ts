import type { Core } from '@strapi/strapi';

import { emailConfigFromEnv } from '../email/config';
import { checkoutConfigIssue, env, isProduction, mediaConfigFromEnv, paymentModeFromEnv, storefrontOrigin, storefrontToken } from './config';

/**
 * One line in the boot log saying what this process will and will not do.
 *
 * Nothing here changes behaviour — every rule is enforced where it applies —
 * but a misconfigured production process should say so once, loudly, at the
 * moment an operator is looking, rather than on the first customer's request.
 * No secret is printed: only which switches are on.
 */
export function startupReport(e = env()): { summary: string; warnings: string[]; errors: string[] } {
  const production = isProduction(e);
  const mode = paymentModeFromEnv(e);
  const issue = checkoutConfigIssue(e);
  const email = emailConfigFromEnv(e);
  const media = mediaConfigFromEnv(e);

  const summary = [
    `storefront API: ${storefrontToken(e) ? 'token set' : 'CLOSED (no STOREFRONT_API_TOKEN)'}`,
    `storefront origin: ${storefrontOrigin(e) ?? 'NOT SET'}`,
    mode.kind === 'disabled'
      ? `payments: off (${mode.reason})`
      : `payments: ${mode.kind}, ${mode.testMode ? 'TEST mode' : 'LIVE mode'}`,
    `checkout: ${issue ? `closed (${issue})` : 'open when the owner enables it'}`,
    `email: ${email.enabled ? `${email.provider}, from ${email.from}` : `off (${email.reason})`}`,
    `media: ${media.kind === 'r2' ? `bucket ${media.bucket}` : media.kind === 'local' ? 'LOCAL DISK' : `INVALID (${media.reason})`}`,
  ].join(' | ');

  const warnings: string[] = [];
  const errors: string[] = [];
  if (production && mode.kind === 'stripe' && mode.testMode) {
    warnings.push(
      'This PRODUCTION process is using Stripe TEST keys (STORE_ALLOW_TEST_PAYMENTS). Orders are flagged as test orders, are excluded from reports and must not be fulfilled.',
    );
  }
  if (production && mode.kind !== 'disabled' && !storefrontOrigin(e)) {
    errors.push(
      'Payment credentials are configured but STOREFRONT_ORIGIN is missing or invalid. Checkout stays CLOSED until it is a bare https origin.',
    );
  }
  if (production && media.kind === 'local') {
    warnings.push(
      'Uploaded images are stored on this container\'s own disk (public/uploads). They are lost when the container is replaced unless a persistent volume is mounted there. Configure the R2_* variables for production.',
    );
  }
  return { summary, warnings, errors };
}

export function reportStartupConfiguration(strapi: Core.Strapi): void {
  const report = startupReport();
  strapi.log.info(`[store] ${report.summary}`);
  for (const warning of report.warnings) strapi.log.warn(`[store] ${warning}`);
  for (const error of report.errors) strapi.log.error(`[store] ${error}`);
}
