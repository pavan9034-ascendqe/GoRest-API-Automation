import { test as base, expect } from '@playwright/test';
import { GoRestApi } from '../api';
import { Auth } from '../auth/Auth';
import { ApiLogger } from '../core/ApiLogger';
import { ShopService } from '../services/ShopService';
import { ResourceTracker } from '../utils/ResourceTracker';

interface Fixtures {
  logger: ApiLogger;
  tracker: ResourceTracker;
  /** Every endpoint, with the main token from .env. */
  api: GoRestApi;
  /** Every endpoint, with no token (anonymous: sample data only). */
  anon: GoRestApi;
  shop: ShopService;
}

/**
 * Dependency graph: logger + tracker -> api -> shop.
 * After each test the API log (tokens masked) is attached to the report, then every row the test
 * created is deleted and every token it made is revoked.
 */
export const test = base.extend<Fixtures>({
  logger: async ({}, use, testInfo) => {
    const logger = new ApiLogger();
    await use(logger);
    await testInfo.attach('api-log.json', { body: logger.toJSON(), contentType: 'application/json' });
  },
  api: async ({ request, logger }, use) => use(new GoRestApi(request, logger)),
  anon: async ({ api }, use) => use(api.as(Auth.none())),
  tracker: async ({ request }, use) => {
    const tracker = new ResourceTracker();
    await use(tracker);
    // Cleanup uses a separate, silent logger so it does not clutter the test's API log.
    await tracker.cleanup(new GoRestApi(request, new ApiLogger()));
  },
  shop: async ({ api, tracker }, use) => use(new ShopService(api, tracker)),
});

export { expect };
