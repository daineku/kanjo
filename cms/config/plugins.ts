import type { Core } from '@strapi/strapi';

import { mediaConfigFromEnv } from '../src/commerce/config';

const allowedMediaTypes = [
  'image/*',
  'video/*',
  'audio/*',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.*',
  'text/plain',
  'text/csv',
];

const deniedTypes = [
  'image/svg+xml',
  'application/vnd.microsoft.portable-executable',
  'application/x-msdownload',
  'application/x-msdos-program',
  'application/x-executable',
  'application/x-dosexec',
  'application/x-sh',
  'text/x-shellscript',
  'application/x-mach-binary',
];

const config = (_: Core.Config.Shared.ConfigParams): Core.Config.Plugin => {
  const media = mediaConfigFromEnv(process.env);
  // A half-configured bucket must not quietly become local disk.
  if (media.kind === 'invalid') throw new Error(`[media] ${media.reason}. Set every R2_* variable, or none.`);
  return {
  // Analytics, supplier imports and TikTok Shop operations (src/plugins/kanjo-ops).
  'kanjo-ops': { enabled: true, resolve: './src/plugins/kanjo-ops' },
  'users-permissions': {
    config: {
      jwtManagement: 'refresh',
      sessions: {
        httpOnly: true,
      },
    },
  },
  upload: {
    config: {
      security: {
        allowedTypes: allowedMediaTypes,
        deniedTypes,
      },
      sizeLimit: 25 * 1024 * 1024,
      // Product images go to Cloudflare R2 when it is configured (a separate
      // bucket from the website's own media); otherwise to public/uploads,
      // which is only appropriate for local development.
      ...(media.kind === 'r2'
        ? {
            provider: 'aws-s3',
            providerOptions: {
              baseUrl: media.baseUrl,
              s3Options: {
                credentials: { accessKeyId: media.accessKeyId, secretAccessKey: media.secretAccessKey },
                region: 'auto',
                endpoint: `https://${media.accountId}.r2.cloudflarestorage.com`,
                // R2 has no ACLs; do not send one.
                params: { Bucket: media.bucket, ACL: undefined },
              },
            },
            // Uploaded files are immutable (hashed names): cache them for a year.
            actionOptions: { upload: { CacheControl: 'public, max-age=31536000, immutable' }, uploadStream: { CacheControl: 'public, max-age=31536000, immutable' } },
          }
        : {}),
    },
  },
  };
};

export default config;
