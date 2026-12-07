import type { Core } from '@strapi/strapi';

import cronTasks from './cron-tasks';

const config = ({ env }: Core.Config.Shared.ConfigParams): Core.Config.Server => ({
  host: env('HOST', '0.0.0.0'),
  port: env.int('PORT', 1337),
  // The CMS's own public origin (https://cms.thekanjo.com). Used for absolute
  // media URLs and the admin's links.
  url: env('PUBLIC_URL', ''),
  // Behind a platform load balancer the client address comes from
  // X-Forwarded-For. Only the LAST `PROXY_TRUSTED_HOPS` entries are trusted
  // (default 1: the one the platform's own proxy appended), so a caller cannot
  // pick its address by sending the header itself. The admin login rate limit
  // depends on this.
  proxy: env.bool('IS_PROXIED', false) ? { koa: true, maxIpsCount: Math.max(1, env.int('PROXY_TRUSTED_HOPS', 1)) } : { koa: false },
  app: {
    keys: env.array('APP_KEYS')!,
  },
  webhooks: {
    populateRelations: env.bool('WEBHOOKS_POPULATE_RELATIONS', false),
  },
  cron: {
    enabled: env.bool('CRON_ENABLED', true),
    tasks: cronTasks,
  },
});

export default config;
