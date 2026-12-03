import { databaseUrl, intEnv, readPem, requireEnv, resolveFromRoot } from '@sinaliza/service-kit';

import { parseCpu, parseMemory } from './cluster/quantity.js';

export const ORCHESTRATOR_CONFIG = Symbol('ORCHESTRATOR_CONFIG');

/** Any provider with the OpenAI chat completions API (Groq by default, RNF15). */
export interface LlmConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
}

/** Guardrail limits (spec, Tabela 3). In Kubernetes they come from a ConfigMap built from values.yaml. */
export interface Policy {
  minReplicas: number;
  maxReplicas: number;
  /** Per container, for limits and requests. */
  maxCpuMillis: number;
  maxMemoryBytes: number;
  hpaMinCpuUtilization: number;
  hpaMaxCpuUtilization: number;
  /** Deployments the orchestrator may change: the Sinaliza services, never itself. */
  managedDeployments: string[];
}

export interface OrchestratorConfig {
  port: number;
  databaseUrl: string;
  jwtPublicKeyPem: string;
  /** The only namespace the orchestrator reads and changes. */
  namespace: string;
  llm: LlmConfig;
  policy: Policy;
  /** How long a plan waits for the administrator's confirmation. */
  planTtlMinutes: number;
}

type Env = Record<string, string | undefined>;

const DEFAULT_MANAGED = [
  'api-gateway',
  'identity-service',
  'municipal-service',
  'occurrence-service',
  'notification-service',
  'backoffice',
];

function quantity(
  env: Env,
  name: string,
  fallback: string,
  parse: (q: string) => number | null,
): number {
  const raw = env[name] || fallback;
  const value = parse(raw);
  if (value === null) throw new Error(`${name} is not a valid quantity: "${raw}"`);
  return value;
}

export function loadPolicy(env: Env = process.env): Policy {
  const policy: Policy = {
    minReplicas: intEnv(env, 'AI_MIN_REPLICAS', 1),
    maxReplicas: intEnv(env, 'AI_MAX_REPLICAS', 5),
    maxCpuMillis: quantity(env, 'AI_MAX_CPU', '1', parseCpu),
    maxMemoryBytes: quantity(env, 'AI_MAX_MEMORY', '1Gi', parseMemory),
    hpaMinCpuUtilization: intEnv(env, 'AI_HPA_MIN_CPU', 50),
    hpaMaxCpuUtilization: intEnv(env, 'AI_HPA_MAX_CPU', 90),
    managedDeployments: env.AI_MANAGED_DEPLOYMENTS
      ? env.AI_MANAGED_DEPLOYMENTS.split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : DEFAULT_MANAGED,
  };
  if (policy.minReplicas < 1 || policy.minReplicas > policy.maxReplicas) {
    throw new Error('AI_MIN_REPLICAS must be at least 1 and not above AI_MAX_REPLICAS');
  }
  if (policy.hpaMinCpuUtilization > policy.hpaMaxCpuUtilization) {
    throw new Error('AI_HPA_MIN_CPU must not be above AI_HPA_MAX_CPU');
  }
  return policy;
}

export function loadConfig(env: Env = process.env): OrchestratorConfig {
  return {
    port: intEnv(env, 'PORT', 3005),
    databaseUrl: databaseUrl(env, 'ORCHESTRATOR', 'orchestrator_db'),
    jwtPublicKeyPem:
      env.JWT_PUBLIC_KEY ?? readPem(resolveFromRoot(requireEnv(env, 'JWT_PUBLIC_KEY_PATH'))),
    namespace: env.K8S_NAMESPACE || 'sinaliza',
    llm: {
      baseUrl: env.LLM_BASE_URL || 'https://api.groq.com/openai/v1',
      model: env.LLM_MODEL || 'openai/gpt-oss-20b',
      apiKey: requireEnv(env, 'LLM_API_KEY'),
      timeoutMs: intEnv(env, 'LLM_TIMEOUT_MS', 20_000),
    },
    policy: loadPolicy(env),
    planTtlMinutes: intEnv(env, 'AI_PLAN_TTL_MINUTES', 10),
  };
}
