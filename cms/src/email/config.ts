/**
 * Transactional email configuration, read from the environment in one place.
 *
 * OFF UNLESS COMPLETE. Email is enabled only when a known provider, its API
 * key and a valid From address are all present. Anything less — a provider
 * with no key, a key with no sender, an unknown provider name — is "off", with
 * the reason stated in the boot log. A half-configured mailer that silently
 * drops order confirmations is worse than one that is plainly switched off.
 *
 * Pure functions of an environment object, like commerce/config.ts, so the
 * tests exercise the real rules.
 */

export type Env = Record<string, string | undefined>;

export type EmailProviderId = 'resend' | 'postmark' | 'memory';

export type EmailConfig =
  | { enabled: false; reason: string }
  | {
      enabled: true;
      provider: EmailProviderId;
      apiKey: string;
      /** `Name <address@domain>` or a bare address. */
      from: string;
      replyTo?: string;
      /** Where operational alerts go. Empty means alerts are not emailed. */
      adminTo: string[];
    };

const ADDRESS = /^[^\s@<>()"',;:\\]+@[^\s@<>()"',;:\\]+\.[^\s@<>()"',;:\\]{2,}$/;

/** Accepts `a@b.co` or `Name <a@b.co>`; returns the bare address, or undefined. */
export function addressOf(value: string | undefined): string | undefined {
  const text = (value ?? '').trim();
  if (!text || /[\r\n]/.test(text)) return undefined;
  const match = /^[^<>]*<([^<>]+)>$/.exec(text);
  const address = (match ? match[1]! : text).trim();
  return ADDRESS.test(address) ? address.toLowerCase() : undefined;
}

export function emailConfigFromEnv(env: Env): EmailConfig {
  const provider = (env.EMAIL_PROVIDER ?? '').trim().toLowerCase();
  if (!provider) return { enabled: false, reason: 'EMAIL_PROVIDER is not set' };

  if (provider === 'memory') {
    // Captures messages in process memory. Automated tests only.
    if (env.NODE_ENV === 'production') return { enabled: false, reason: 'the memory provider cannot run in production' };
  } else if (provider !== 'resend' && provider !== 'postmark') {
    return { enabled: false, reason: `unknown EMAIL_PROVIDER "${provider}"` };
  }

  const apiKey = (env.EMAIL_API_KEY ?? '').trim();
  if (provider !== 'memory' && apiKey.length < 16) return { enabled: false, reason: 'EMAIL_API_KEY is missing' };

  const from = (env.EMAIL_FROM ?? '').trim();
  if (!addressOf(from)) return { enabled: false, reason: 'EMAIL_FROM is missing or is not an email address' };

  const replyTo = (env.EMAIL_REPLY_TO ?? '').trim();
  if (replyTo && !addressOf(replyTo)) return { enabled: false, reason: 'EMAIL_REPLY_TO is not an email address' };

  const adminTo = (env.EMAIL_ADMIN_TO ?? '')
    .split(',')
    .map((entry) => addressOf(entry))
    .filter((entry): entry is string => Boolean(entry));

  return {
    enabled: true,
    provider: provider as EmailProviderId,
    apiKey,
    from,
    ...(replyTo ? { replyTo } : {}),
    adminTo,
  };
}
