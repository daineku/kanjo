import type { Core } from '@strapi/strapi';

import { computeAnalytics } from './commerce/analytics';
import { registerGuards } from './commerce/guards';
import { auditAdministration, closePublicRegistration, ensureFirstAdmin, registerOperations } from './commerce/operations';
import { ensureRoles } from './commerce/roles';
import { importerOps } from './importer';
import { seedStructure } from './seed/structure';
import { tikTokOps } from './tiktok';

/**
 * The store's CMS and commerce backend (LAPFIRE Parts).
 *
 *   register   installs the Document Service guards (src/commerce/guards.ts)
 *              before anything can write.
 *   bootstrap  seeds the store STRUCTURE into empty tables (categories,
 *              vehicles, settings, disabled shipping zones, draft policies)
 *              and re-applies the Fulfillment Partner role definition.
 *
 * No products, prices, stock, rates or reviews are ever created at boot.
 */
export default {
  register({ strapi }: { strapi: Core.Strapi }) {
    registerGuards(strapi);
    // Closes first-admin self-registration in production and adds /_ready.
    registerOperations(strapi);
    // The kanjo-ops admin plugin's plain-JS server reaches the compiled app
    // code through this one handle (src/plugins/kanjo-ops/server).
    (strapi as any).kanjo = { analytics: computeAnalytics, importer: importerOps, tiktok: tikTokOps };
  },

  async bootstrap({ strapi }: { strapi: Core.Strapi }) {
    if ((process.env.STORE_SKIP_BOOTSTRAP_SEED ?? process.env.KANJO_SKIP_BOOTSTRAP_SEED) !== 'true') {
      const seeded = await seedStructure(strapi);
      if (seeded.length > 0) strapi.log.info(`[seed] created: ${seeded.join(', ')}`);
    }
    // Real unique constraints for idempotency keys; throws if they cannot be
    // guaranteed. See commerce/integrity.ts.
    const { ensureUniqueIndexes } = await import('./commerce/integrity');
    await ensureUniqueIndexes(strapi);

    // Throws, stopping the boot, only if the role holds more than its
    // definition and that could not be undone. See commerce/roles.ts.
    const roleState = await ensureRoles(strapi);
    if (roleState === 'revoked') {
      const { audit } = await import('./commerce/audit');
      await audit(strapi, { action: 'roles.fulfillment_revoked', summary: 'Fulfillment Partner permissions did not match their definition and were revoked at boot.' });
    }
    // The first Super Admin comes from the host's environment, never from
    // whoever reaches the admin URL first. See commerce/operations.ts.
    await closePublicRegistration(strapi);
    auditAdministration(strapi);
    await ensureFirstAdmin(strapi);
    const { reportStartupConfiguration } = await import('./commerce/startup');
    reportStartupConfiguration(strapi);
  },
};
