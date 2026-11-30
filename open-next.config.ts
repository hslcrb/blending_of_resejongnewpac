import { defineCloudflareConfig } from '@opennextjs/cloudflare';

// Pages and the weather endpoint are dynamic. No persistent ISR store is needed.
export default defineCloudflareConfig();
