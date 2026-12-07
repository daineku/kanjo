import type { EmailConfig } from './config';

/**
 * Email providers, behind one small interface.
 *
 * Each adapter is a single authenticated HTTPS request made with the
 * platform's own `fetch` — no SDK, no new dependency — so adding a provider is
 * one function, and nothing else in the store knows which one is in use.
 *
 * NEITHER REAL ADAPTER HAS BEEN RUN AGAINST ITS PROVIDER FROM THIS REPOSITORY.
 * They are written to the providers' published request shapes and exercised
 * here with a stubbed `fetch`; the first staging deployment with real
 * credentials is the test that counts.
 */

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Provider-side idempotency / correlation, where supported. */
  idempotencyKey?: string;
};

export type SendResult = { ok: true; messageId?: string } | { ok: false; error: string; retryable: boolean };

export type EmailProvider = {
  readonly id: string;
  send(message: EmailMessage): Promise<SendResult>;
};

type Enabled = Extract<EmailConfig, { enabled: true }>;
type FetchLike = (url: string, init: any) => Promise<{ ok: boolean; status: number; json(): Promise<any>; text(): Promise<string> }>;

const TIMEOUT_MS = 6000;

async function post(fetchImpl: FetchLike, url: string, headers: Record<string, string>, body: unknown, messageId: (json: any) => string | undefined): Promise<SendResult> {
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) {
      const json = await response.json().catch(() => ({}));
      return { ok: true, messageId: messageId(json) };
    }
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    // 4xx (bad address, unverified sender, bad key) will not fix itself; 408,
    // 429 and 5xx might.
    const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
    return { ok: false, error: `HTTP ${response.status}${detail ? `: ${detail}` : ''}`, retryable };
  } catch (error) {
    return { ok: false, error: (error as Error).message || 'network error', retryable: true };
  }
}

export function createResendProvider(config: Enabled, fetchImpl: FetchLike = fetch as any): EmailProvider {
  return {
    id: 'resend',
    send: (message) =>
      post(
        fetchImpl,
        'https://api.resend.com/emails',
        {
          authorization: `Bearer ${config.apiKey}`,
          ...(message.idempotencyKey ? { 'idempotency-key': message.idempotencyKey.slice(0, 256) } : {}),
        },
        {
          from: config.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          html: message.html,
          ...(config.replyTo ? { reply_to: config.replyTo } : {}),
        },
        (json) => (typeof json?.id === 'string' ? json.id : undefined),
      ),
  };
}

export function createPostmarkProvider(config: Enabled, fetchImpl: FetchLike = fetch as any): EmailProvider {
  return {
    id: 'postmark',
    send: (message) =>
      post(
        fetchImpl,
        'https://api.postmarkapp.com/email',
        { 'x-postmark-server-token': config.apiKey },
        {
          From: config.from,
          To: message.to,
          Subject: message.subject,
          TextBody: message.text,
          HtmlBody: message.html,
          MessageStream: 'outbound',
          ...(config.replyTo ? { ReplyTo: config.replyTo } : {}),
        },
        (json) => (typeof json?.MessageID === 'string' ? json.MessageID : undefined),
      ),
  };
}

/** Automated tests only (refused in production by ./config.ts). */
export const memoryOutbox: EmailMessage[] = [];
let memoryFailure: SendResult | undefined;
export function failNextMemorySends(result: SendResult | undefined) {
  memoryFailure = result;
}

function createMemoryProvider(): EmailProvider {
  return {
    id: 'memory',
    async send(message) {
      if (memoryFailure) return memoryFailure;
      memoryOutbox.push(message);
      return { ok: true, messageId: `memory-${memoryOutbox.length}` };
    },
  };
}

export function createEmailProvider(config: Enabled): EmailProvider {
  if (config.provider === 'resend') return createResendProvider(config);
  if (config.provider === 'postmark') return createPostmarkProvider(config);
  return createMemoryProvider();
}
