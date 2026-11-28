import { writeFileSync } from 'node:fs';
import { APP_VERSION, APP_UPDATED_AT } from '../src/version.js';
writeFileSync(new URL('../public/version.json', import.meta.url), JSON.stringify({ version: APP_VERSION, updatedAt: APP_UPDATED_AT, commit: process.env.VERCEL_GIT_COMMIT_SHA || 'local' }) + '\n');
