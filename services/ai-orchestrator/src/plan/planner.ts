import type { Manifest, NamespaceState, Operation, ResourceValues } from '../cluster/cluster.js';
import type { ChangeIntent, ResourceSpec } from '../intent/intent.schema.js';

export interface Change {
  /** What changes, in Portuguese («Réplicas do occurrence-service»). */
  what: string;
  before: string;
  after: string;
}

/** What the administrator sees before confirming (RF05), stored with the request. */
export interface Plan {
  summary: string;
  changes: Change[];
  warnings: string[];
  operations: Operation[];
}

export const AI_LABELS = {
  'app.kubernetes.io/part-of': 'sinaliza',
  'app.kubernetes.io/managed-by': 'sinaliza-ai-orchestrator',
};

/** Fixed names: asking again replaces the same object instead of piling up new ones. */
export const LIMIT_RANGE_NAME = 'sinaliza-ai-limits';
export const RESOURCE_QUOTA_NAME = 'sinaliza-ai-quota';

const NONE = '-';

function show(values: ResourceValues | undefined): string {
  const parts = [values?.cpu && `CPU ${values.cpu}`, values?.memory && `memória ${values.memory}`];
  return parts.filter(Boolean).join(', ') || NONE;
}

/** Only the fields that were given (Kubernetes rejects empty strings). */
function clean(values: ResourceSpec | undefined): Record<string, string> | undefined {
  if (!values) return undefined;
  const out: Record<string, string> = {};
  if (values.cpu) out.cpu = values.cpu;
  if (values.memory) out.memory = values.memory;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * `labelled`: objects the orchestrator creates get its labels. Objects installed by Helm keep
 * theirs, or `helm upgrade` would no longer recognise them as part of the release.
 */
function manifest(
  apiVersion: string,
  kind: string,
  name: string,
  namespace: string,
  fields: Record<string, unknown>,
  labelled = true,
): Manifest {
  const metadata = labelled ? { name, namespace, labels: { ...AI_LABELS } } : { name, namespace };
  return { apiVersion, kind, metadata, ...fields };
}

function hpaManifest(
  name: string,
  target: string,
  namespace: string,
  min: number,
  max: number,
  cpu: number,
  labelled: boolean,
): Manifest {
  return manifest(
    'autoscaling/v2',
    'HorizontalPodAutoscaler',
    name,
    namespace,
    {
      spec: {
        scaleTargetRef: { apiVersion: 'apps/v1', kind: 'Deployment', name: target },
        minReplicas: min,
        maxReplicas: max,
        metrics: [
          {
            type: 'Resource',
            resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: cpu } },
          },
        ],
      },
    },
    labelled,
  );
}

function deploymentRef(name: string, namespace: string): Manifest {
  return { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name, namespace } };
}

/** NetworkPolicy names: at most 63 characters (DNS label). */
export function policyName(target: string, from: string[]): string {
  const name = `ai-allow-${[...from].sort().join('-')}-to-${target}`;
  return name.length <= 63 ? name : `ai-allow-to-${target}-${from.length}`.slice(0, 63);
}

/**
 * Turns an intent that passed the guardrails into Kubernetes operations, with a summary of the
 * effect (spec 6.1, step 5). The operations are tested with a dry-run before being shown.
 */
export function buildPlan(intent: ChangeIntent, state: NamespaceState): Plan {
  const ns = state.namespace;
  switch (intent.action) {
    case 'scale': {
      const deployment = state.deployments.find((d) => d.name === intent.target);
      const hpa = state.hpas.find((h) => h.target === intent.target);
      if (hpa) {
        // The HPA would undo a manual change of replicas, so the plan moves its minimum instead.
        const max = Math.max(hpa.maxReplicas, intent.replicas);
        return {
          summary: `O ${intent.target} tem autoscaling: o mínimo do HPA passa a ${intent.replicas} réplicas${max === hpa.maxReplicas ? '' : ` e o máximo a ${max}`}.`,
          changes: [
            {
              what: `Mínimo de réplicas do HPA ${hpa.name}`,
              before: String(hpa.minReplicas),
              after: String(intent.replicas),
            },
            ...(max === hpa.maxReplicas
              ? []
              : [
                  {
                    what: `Máximo de réplicas do HPA ${hpa.name}`,
                    before: String(hpa.maxReplicas),
                    after: String(max),
                  },
                ]),
          ],
          warnings: [],
          operations: [
            {
              type: 'apply',
              manifest: hpaManifest(
                hpa.name,
                intent.target,
                ns,
                intent.replicas,
                max,
                hpa.cpuUtilization ?? 70,
                false,
              ),
            },
          ],
        };
      }
      return {
        summary: `Alterar o número de réplicas do ${intent.target} de ${deployment?.replicas ?? NONE} para ${intent.replicas}.`,
        changes: [
          {
            what: `Réplicas do ${intent.target}`,
            before: String(deployment?.replicas ?? NONE),
            after: String(intent.replicas),
          },
        ],
        warnings: [],
        operations: [
          {
            type: 'patch',
            target: deploymentRef(intent.target, ns),
            body: { spec: { replicas: intent.replicas } },
          },
        ],
      };
    }

    case 'set_resources': {
      const deployment = state.deployments.find((d) => d.name === intent.target);
      const container = deployment?.container ?? intent.target;
      const requests = clean(intent.requests);
      const limits = clean(intent.limits);
      const after = {
        requests: { ...deployment?.resources.requests, ...requests },
        limits: { ...deployment?.resources.limits, ...limits },
      };
      return {
        summary: `Alterar os recursos do ${intent.target}: pedidos ${show(after.requests)}; limites ${show(after.limits)}.`,
        changes: [
          ...(requests
            ? [
                {
                  what: `Pedidos do ${intent.target}`,
                  before: show(deployment?.resources.requests),
                  after: show(after.requests),
                },
              ]
            : []),
          ...(limits
            ? [
                {
                  what: `Limites do ${intent.target}`,
                  before: show(deployment?.resources.limits),
                  after: show(after.limits),
                },
              ]
            : []),
        ],
        warnings: ['Os pods do serviço são recriados um a um (rolling update).'],
        operations: [
          {
            type: 'patch',
            target: deploymentRef(intent.target, ns),
            body: {
              spec: {
                template: {
                  spec: {
                    containers: [
                      {
                        name: container,
                        resources: {
                          ...(requests ? { requests } : {}),
                          ...(limits ? { limits } : {}),
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
        ],
      };
    }

    case 'autoscale': {
      const hpa = state.hpas.find((h) => h.target === intent.target);
      const name = hpa?.name ?? intent.target;
      const before = hpa
        ? `${hpa.minReplicas} a ${hpa.maxReplicas} réplicas, CPU ${hpa.cpuUtilization ?? NONE} %`
        : 'sem autoscaling';
      return {
        summary: `${hpa ? 'Alterar' : 'Criar'} o autoscaling do ${intent.target}: ${intent.minReplicas} a ${intent.maxReplicas} réplicas, CPU alvo ${intent.cpuUtilization} %.`,
        changes: [
          {
            what: `HPA do ${intent.target}`,
            before,
            after: `${intent.minReplicas} a ${intent.maxReplicas} réplicas, CPU ${intent.cpuUtilization} %`,
          },
        ],
        warnings: [],
        operations: [
          {
            type: 'apply',
            manifest: hpaManifest(
              name,
              intent.target,
              ns,
              intent.minReplicas,
              intent.maxReplicas,
              intent.cpuUtilization,
              hpa === undefined,
            ),
          },
        ],
      };
    }

    case 'limit_range': {
      const current = state.limitRanges.find((l) => l.name === LIMIT_RANGE_NAME);
      const max = clean(intent.max);
      return {
        summary: `Aplicar valores por omissão aos contentores do namespace: pedidos ${show(intent.defaultRequest)}; limites ${show(intent.defaultLimit)}${max ? `; máximo ${show(max)}` : ''}.`,
        changes: [
          {
            what: `LimitRange ${LIMIT_RANGE_NAME}`,
            before: current
              ? `pedidos ${show(current.defaultRequest)}; limites ${show(current.defaultLimit)}`
              : 'não existe',
            after: `pedidos ${show(intent.defaultRequest)}; limites ${show(intent.defaultLimit)}`,
          },
        ],
        warnings: [
          'Só se aplica a contentores criados a partir de agora que não definam os seus próprios valores.',
        ],
        operations: [
          {
            type: 'apply',
            manifest: manifest('v1', 'LimitRange', LIMIT_RANGE_NAME, ns, {
              spec: {
                limits: [
                  {
                    type: 'Container',
                    default: clean(intent.defaultLimit),
                    ...(clean(intent.defaultRequest)
                      ? { defaultRequest: clean(intent.defaultRequest) }
                      : {}),
                    ...(max ? { max } : {}),
                  },
                ],
              },
            }),
          },
        ],
      };
    }

    case 'resource_quota': {
      const hard: Record<string, string> = {};
      const requests = clean(intent.requests);
      const limits = clean(intent.limits);
      if (requests?.cpu) hard['requests.cpu'] = requests.cpu;
      if (requests?.memory) hard['requests.memory'] = requests.memory;
      if (limits?.cpu) hard['limits.cpu'] = limits.cpu;
      if (limits?.memory) hard['limits.memory'] = limits.memory;
      if (intent.pods !== undefined) hard.pods = String(intent.pods);
      const current = state.resourceQuotas.find((q) => q.name === RESOURCE_QUOTA_NAME);
      const text = (map: Record<string, string>): string =>
        Object.entries(map)
          .map(([k, v]) => `${k} ${v}`)
          .join(', ') || NONE;
      return {
        summary: `Limitar o total de recursos do namespace: ${text(hard)}.`,
        changes: [
          {
            what: `ResourceQuota ${RESOURCE_QUOTA_NAME}`,
            before: current ? text(current.hard) : 'não existe',
            after: text(hard),
          },
        ],
        warnings: [
          'Com uma quota de CPU ou memória, todos os pods novos têm de declarar esses recursos (os do Sinaliza declaram).',
        ],
        operations: [
          {
            type: 'apply',
            manifest: manifest('v1', 'ResourceQuota', RESOURCE_QUOTA_NAME, ns, { spec: { hard } }),
          },
        ],
      };
    }

    case 'allow_traffic': {
      const name = policyName(intent.target, intent.from);
      return {
        summary: `Permitir que ${intent.from.join(', ')} ${intent.from.length > 1 ? 'liguem' : 'ligue'} ao ${intent.target}${intent.port ? ` na porta ${intent.port}` : ''}.`,
        changes: [
          {
            what: `NetworkPolicy ${name}`,
            before: state.networkPolicies.some((p) => p.name === name) ? 'existe' : 'não existe',
            after: `${intent.from.join(', ')} → ${intent.target}`,
          },
        ],
        warnings: ['As outras políticas mantêm-se: esta só acrescenta uma ligação permitida.'],
        operations: [
          {
            type: 'apply',
            manifest: manifest('networking.k8s.io/v1', 'NetworkPolicy', name, ns, {
              spec: {
                podSelector: { matchLabels: { 'app.kubernetes.io/name': intent.target } },
                policyTypes: ['Ingress'],
                ingress: [
                  {
                    from: intent.from.map((f) => ({
                      podSelector: { matchLabels: { 'app.kubernetes.io/name': f } },
                    })),
                    ...(intent.port ? { ports: [{ protocol: 'TCP', port: intent.port }] } : {}),
                  },
                ],
              },
            }),
          },
        ],
      };
    }
  }
}
