import { z } from 'zod';

// The only shape the language model may answer with (RNF14). Anything else is refused before the
// guardrails, and nothing the model writes reaches the Kubernetes API without passing them.

const name = z.string().trim().min(1).max(63);
const resources = z.object({
  cpu: z.string().trim().min(1).max(16).optional().describe('Ex.: "500m" ou "1"'),
  memory: z.string().trim().min(1).max(16).optional().describe('Ex.: "256Mi" ou "1Gi"'),
});

export const QUERY_SUBJECTS = [
  'replicas',
  'pods',
  'resources',
  'autoscaling',
  'network',
  'quotas',
] as const;
export type QuerySubject = (typeof QUERY_SUBJECTS)[number];

export const FORBIDDEN_OPERATIONS = ['delete', 'rbac', 'privileged', 'other'] as const;

export const intentSchema = z.discriminatedUnion('action', [
  z
    .object({ action: z.literal('scale'), target: name, replicas: z.number().int() })
    .describe('Change the number of replicas of a Deployment.'),
  z
    .object({
      action: z.literal('set_resources'),
      target: name,
      requests: resources.optional(),
      limits: resources.optional(),
    })
    .refine((i) => Boolean(i.requests ?? i.limits), { message: 'requests or limits is required' })
    .describe('Set CPU/memory requests and limits of the main container of a Deployment.'),
  z
    .object({
      action: z.literal('autoscale'),
      target: name,
      minReplicas: z.number().int(),
      maxReplicas: z.number().int(),
      cpuUtilization: z.number().int().describe('Target average CPU utilisation, in percent.'),
    })
    .describe('Create or change the HorizontalPodAutoscaler of a Deployment.'),
  z
    .object({
      action: z.literal('limit_range'),
      defaultRequest: resources,
      defaultLimit: resources,
      max: resources.optional(),
    })
    .refine((i) => Boolean(i.defaultLimit.cpu ?? i.defaultLimit.memory), {
      message: 'defaultLimit needs cpu or memory',
    })
    .describe('Default (and optionally maximum) container resources for the namespace.'),
  z
    .object({
      action: z.literal('resource_quota'),
      requests: resources.optional(),
      limits: resources.optional(),
      pods: z.number().int().optional(),
    })
    .refine((i) => Boolean(i.requests ?? i.limits ?? i.pods), {
      message: 'at least one limit is required',
    })
    .describe('Total resources the namespace may use.'),
  z
    .object({
      action: z.literal('allow_traffic'),
      target: name,
      from: z.array(name).min(1).max(10),
      port: z.number().int().min(1).max(65535).optional(),
    })
    .describe('NetworkPolicy that lets the "from" components connect to "target".'),
  z
    .object({
      action: z.literal('query'),
      subject: z.enum(QUERY_SUBJECTS),
      target: name.optional(),
      onlyProblems: z
        .boolean()
        .optional()
        .describe('true for questions about pods that restart, fail or are not ready.'),
    })
    .describe('A question about the current state; changes nothing.'),
  z
    .object({
      action: z.literal('forbidden'),
      operation: z.enum(FORBIDDEN_OPERATIONS),
      target: name.optional(),
    })
    .describe(
      'Anything else that changes the cluster: deleting, RBAC, privileged pods, hostPath, other kinds.',
    ),
  z
    .object({
      action: z.literal('clarify'),
      question: z.string().trim().min(1).max(300).describe('Question in European Portuguese.'),
    })
    .describe('The request is ambiguous: ask the administrator one question.'),
]);

export type Intent = z.infer<typeof intentSchema>;
export type ChangeIntent = Extract<
  Intent,
  {
    action:
      'scale' | 'set_resources' | 'autoscale' | 'limit_range' | 'resource_quota' | 'allow_traffic';
  }
>;
export type ResourceSpec = z.infer<typeof resources>;

/** JSON Schema sent to the model in the system prompt. */
export const INTENT_JSON_SCHEMA = z.toJSONSchema(intentSchema, { unrepresentable: 'any' });

/** Models often write `null` for fields they leave out; the schema expects them absent. */
export function dropNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropNulls);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== null)
        .map(([k, v]) => [k, dropNulls(v)]),
    );
  }
  return value;
}

export function parseIntent(raw: string): Intent | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = intentSchema.safeParse(dropNulls(json));
  return result.success ? result.data : null;
}

export function isChange(intent: Intent): intent is ChangeIntent {
  return !['query', 'forbidden', 'clarify'].includes(intent.action);
}
