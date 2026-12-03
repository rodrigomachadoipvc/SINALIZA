import { generateKeyPairSync } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import type { INestApplication } from '@nestjs/common';
import { JwtSigner } from '@sinaliza/service-kit';
import { UserRole } from '@sinaliza/shared';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import request from 'supertest';

import { createApp } from '../src/app.js';
import {
  Cluster,
  ClusterError,
  type NamespaceState,
  type Operation,
} from '../src/cluster/cluster.js';
import { loadPolicy, type OrchestratorConfig } from '../src/config.js';

/** In-memory namespace: records every operation instead of calling a real API server. */
export class FakeCluster extends Cluster {
  readonly executed: { operation: Operation; dryRun: boolean }[] = [];
  /** Message of the error the next dry-run fails with. */
  rejectDryRun: string | null = null;

  constructor(public state: NamespaceState) {
    super();
  }

  snapshot(): Promise<NamespaceState> {
    return Promise.resolve(structuredClone(this.state));
  }

  execute(operation: Operation, dryRun: boolean): Promise<void> {
    if (dryRun && this.rejectDryRun) {
      return Promise.reject(new ClusterError(this.rejectDryRun, 422));
    }
    this.executed.push({ operation, dryRun });
    return Promise.resolve();
  }

  ping(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

/** OpenAI-compatible stand-in for the provider: answers the queued replies in order. */
export class FakeLlm {
  readonly prompts: string[] = [];
  private readonly replies: { status: number; content?: string }[] = [];
  private server!: Server;

  answer(content: unknown): void {
    this.replies.push({ status: 200, content: JSON.stringify(content) });
  }

  fail(status: number): void {
    this.replies.push({ status });
  }

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        const parsed = JSON.parse(body) as { messages: { content: string }[] };
        this.prompts.push(parsed.messages.at(-1)?.content ?? '');
        const reply = this.replies.shift() ?? { status: 500 };
        res.writeHead(reply.status, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify(
            reply.status === 200
              ? { choices: [{ message: { role: 'assistant', content: reply.content } }] }
              : { error: { message: 'simulated failure' } },
          ),
        );
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', () => resolve()));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/openai/v1`;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}

export interface Harness {
  app: INestApplication;
  http: () => ReturnType<typeof request>;
  db: pg.Client;
  cluster: FakeCluster;
  llm: FakeLlm;
  /** Access tokens signed with the test key pair; `admin2` is a second administrator. */
  tokens: Record<UserRole | 'admin2', string>;
  stop: () => Promise<void>;
}

async function applyMigrations(client: pg.Client): Promise<void> {
  const dir = join(import.meta.dirname, '..', 'prisma', 'migrations');
  for (const name of readdirSync(dir)
    .filter((n) => /^\d+_/.test(n))
    .sort()) {
    await client.query(readFileSync(join(dir, name, 'migration.sql'), 'utf8'));
  }
}

export async function startHarness(initial: NamespaceState): Promise<Harness> {
  const postgres: StartedPostgreSqlContainer = await new PostgreSqlContainer(
    'postgis/postgis:16-3.6-alpine',
  )
    .withDatabase('orchestrator_db')
    .start();
  const db = new pg.Client({ connectionString: postgres.getConnectionUri() });
  await db.connect();
  await applyMigrations(db);

  const keys = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const signer = await JwtSigner.fromPem(keys.privateKey, '15m');
  const tokens = {} as Harness['tokens'];
  for (const role of Object.values(UserRole)) {
    tokens[role] = await signer.sign({
      id: `00000000-0000-4000-8000-00000000000${role.length}`,
      role,
      email: `${role.toLowerCase()}@test.pt`,
      name: role,
    });
  }
  tokens.admin2 = await signer.sign({
    id: '00000000-0000-4000-8000-000000000009',
    role: UserRole.ADMIN,
    email: 'admin2@test.pt',
    name: 'Outro administrador',
  });

  const llm = new FakeLlm();
  const cluster = new FakeCluster(initial);
  const config: OrchestratorConfig = {
    port: 0,
    databaseUrl: postgres.getConnectionUri(),
    jwtPublicKeyPem: keys.publicKey,
    namespace: initial.namespace,
    llm: { baseUrl: await llm.start(), model: 'test-model', apiKey: 'test-key', timeoutMs: 2000 },
    policy: loadPolicy({}),
    planTtlMinutes: 10,
  };
  const { app } = await createApp(config, ['error'], { cluster });
  await app.init();

  return {
    app,
    http: () => request(app.getHttpServer()),
    db,
    cluster,
    llm,
    tokens,
    stop: async () => {
      await app.close();
      await llm.stop();
      await db.end();
      await postgres.stop();
    },
  };
}
