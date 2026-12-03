// Writes the OpenAPI spec to docs/api/ai-orchestrator.json (no database, cluster or model needed).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { repoRoot } from '@sinaliza/service-kit';

import { createApp } from './app.js';
import { loadConfig } from './config.js';

const { app, document } = await createApp(
  loadConfig({
    DATABASE_URL: 'postgresql://localhost:5432/orchestrator_db',
    LLM_API_KEY: 'not-used',
    ...process.env,
  }),
);
const dir = join(repoRoot(), 'docs', 'api');
mkdirSync(dir, { recursive: true });
const file = join(dir, 'ai-orchestrator.json');
writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`);
await app.close();
console.warn(`OpenAPI written to ${file}`);
