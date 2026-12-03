import type { NamespaceState, ResourceValues } from '../cluster/cluster.js';
import { formatCpu, formatMemory, parseCpu, parseMemory } from '../cluster/quantity.js';
import type { Policy } from '../config.js';
import type { ChangeIntent, Intent } from '../intent/intent.schema.js';

/** Rule names as in the spec (Tabela 3), stored in the audit. */
export const Rule = {
  SCOPE: 'Âmbito',
  RESOURCES: 'Recursos permitidos',
  FORBIDDEN: 'Operações proibidas',
  REPLICAS: 'Réplicas',
  CPU_MEMORY: 'CPU e memória',
  HPA: 'HPA',
  NETWORK: 'NetworkPolicy',
} as const;
export type Rule = (typeof Rule)[keyof typeof Rule];

export type Verdict = { allowed: true } | { allowed: false; rule: Rule; reason: string };

const ALLOW: Verdict = { allowed: true };
const deny = (rule: Rule, reason: string): Verdict => ({ allowed: false, rule, reason });

const FORBIDDEN_REASONS = {
  delete:
    'Apagar namespaces, volumes (PVC), Secrets, StatefulSets ou outros recursos não é permitido.',
  rbac: 'Alterar permissões (RBAC) não é permitido.',
  privileged: 'Criar pods privilegiados ou com hostPath não é permitido.',
  other:
    'Só são suportadas réplicas, recursos de CPU e memória, HPA, NetworkPolicy, LimitRange e ResourceQuota.',
} as const;

export interface Totals {
  cpu: number;
  memory: number;
}

/** Sum of the requests or limits of every running container, in millicores and bytes. */
export function usage(state: NamespaceState, kind: 'requests' | 'limits'): Totals {
  const totals = { cpu: 0, memory: 0 };
  for (const pod of state.pods) {
    if (pod.phase !== 'Running' && pod.phase !== 'Pending') continue;
    for (const c of pod.containers) {
      totals.cpu += parseCpu(c[kind].cpu ?? '') ?? 0;
      totals.memory += parseMemory(c[kind].memory ?? '') ?? 0;
    }
  }
  return totals;
}

/** Largest container limit in the namespace (a LimitRange max below it would block that pod). */
function largestLimit(state: NamespaceState): Totals {
  const max = { cpu: 0, memory: 0 };
  for (const pod of state.pods) {
    for (const c of pod.containers) {
      max.cpu = Math.max(max.cpu, parseCpu(c.limits.cpu ?? '') ?? 0);
      max.memory = Math.max(max.memory, parseMemory(c.limits.memory ?? '') ?? 0);
    }
  }
  return max;
}

interface Parsed {
  cpu?: number | undefined;
  memory?: number | undefined;
}

/** Parses the given values; a string describing the first invalid one otherwise. */
function parse(values: ResourceValues | undefined, label: string): Parsed | string {
  const out: Parsed = {};
  if (values?.cpu !== undefined) {
    const cpu = parseCpu(values.cpu);
    if (cpu === null) return `O valor de CPU «${values.cpu}» (${label}) não é válido.`;
    out.cpu = cpu;
  }
  if (values?.memory !== undefined) {
    const memory = parseMemory(values.memory);
    if (memory === null) return `O valor de memória «${values.memory}» (${label}) não é válido.`;
    out.memory = memory;
  }
  return out;
}

function aboveMax(values: Parsed, policy: Policy, label: string): string | null {
  if (values.cpu !== undefined && values.cpu > policy.maxCpuMillis) {
    return `O máximo de CPU por contentor é ${formatCpu(policy.maxCpuMillis)} (${label}: ${formatCpu(values.cpu)}).`;
  }
  if (values.memory !== undefined && values.memory > policy.maxMemoryBytes) {
    return `O máximo de memória por contentor é ${formatMemory(policy.maxMemoryBytes)} (${label}: ${formatMemory(values.memory)}).`;
  }
  return null;
}

function requestsAboveLimits(requests: Parsed, limits: Parsed): string | null {
  if (requests.cpu !== undefined && limits.cpu !== undefined && requests.cpu > limits.cpu) {
    return `O pedido de CPU (${formatCpu(requests.cpu)}) não pode ser maior do que o limite (${formatCpu(limits.cpu)}).`;
  }
  if (
    requests.memory !== undefined &&
    limits.memory !== undefined &&
    requests.memory > limits.memory
  ) {
    return `O pedido de memória (${formatMemory(requests.memory)}) não pode ser maior do que o limite (${formatMemory(limits.memory)}).`;
  }
  return null;
}

/** The target must be one of the Sinaliza Deployments the orchestrator may change. */
function checkTarget(target: string, state: NamespaceState, policy: Policy, verb: string): Verdict {
  if (state.statefulSets.some((s) => s.name === target)) {
    return verb === 'escalar'
      ? deny(
          Rule.REPLICAS,
          `As bases de dados e o RabbitMQ (StatefulSets) não são escalados: «${target}».`,
        )
      : deny(Rule.SCOPE, `«${target}» é um StatefulSet de infraestrutura e não pode ser alterado.`);
  }
  if (
    !policy.managedDeployments.includes(target) ||
    !state.deployments.some((d) => d.name === target)
  ) {
    return deny(
      Rule.SCOPE,
      `«${target}» não é um serviço do Sinaliza que o orquestrador possa ${verb}. Serviços: ${policy.managedDeployments.join(', ')}.`,
    );
  }
  return ALLOW;
}

function checkReplicas(replicas: number, policy: Policy, what: string): Verdict {
  if (replicas < policy.minReplicas || replicas > policy.maxReplicas) {
    return deny(
      Rule.REPLICAS,
      `${what} tem de estar entre ${policy.minReplicas} e ${policy.maxReplicas} (pedido: ${replicas}).`,
    );
  }
  return ALLOW;
}

function checkScale(
  intent: Extract<ChangeIntent, { action: 'scale' }>,
  state: NamespaceState,
  policy: Policy,
): Verdict {
  const target = checkTarget(intent.target, state, policy, 'escalar');
  if (!target.allowed) return target;
  const replicas = checkReplicas(intent.replicas, policy, 'O número de réplicas');
  if (!replicas.allowed) return replicas;
  // With an HPA the plan raises its minimum (and the maximum if needed): it must stay in range.
  const hpa = state.hpas.find((h) => h.target === intent.target);
  if (hpa && Math.max(hpa.maxReplicas, intent.replicas) > policy.maxReplicas) {
    return deny(Rule.HPA, `O máximo do HPA não pode passar de ${policy.maxReplicas} réplicas.`);
  }
  return ALLOW;
}

function checkResources(
  intent: Extract<ChangeIntent, { action: 'set_resources' }>,
  state: NamespaceState,
  policy: Policy,
): Verdict {
  const target = checkTarget(intent.target, state, policy, 'alterar');
  if (!target.allowed) return target;
  const requests = parse(intent.requests, 'pedido');
  if (typeof requests === 'string') return deny(Rule.CPU_MEMORY, requests);
  const limits = parse(intent.limits, 'limite');
  if (typeof limits === 'string') return deny(Rule.CPU_MEMORY, limits);
  const tooHigh = aboveMax(requests, policy, 'pedido') ?? aboveMax(limits, policy, 'limite');
  if (tooHigh) return deny(Rule.CPU_MEMORY, tooHigh);

  // Compare with the values that stay as they are.
  const current = state.deployments.find((d) => d.name === intent.target)?.resources;
  const currentRequests = parse(current?.requests, 'pedido atual');
  const currentLimits = parse(current?.limits, 'limite atual');
  const merged = (now: Parsed | string, next: Parsed): Parsed => ({
    ...(typeof now === 'string' ? {} : now),
    ...Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)),
  });
  const order = requestsAboveLimits(
    merged(currentRequests, requests),
    merged(currentLimits, limits),
  );
  if (order) return deny(Rule.CPU_MEMORY, order);
  return ALLOW;
}

function checkAutoscale(
  intent: Extract<ChangeIntent, { action: 'autoscale' }>,
  state: NamespaceState,
  policy: Policy,
): Verdict {
  const target = checkTarget(intent.target, state, policy, 'alterar');
  if (!target.allowed) return target;
  if (intent.minReplicas < policy.minReplicas || intent.maxReplicas > policy.maxReplicas) {
    return deny(
      Rule.HPA,
      `O HPA tem de ficar entre ${policy.minReplicas} e ${policy.maxReplicas} réplicas (pedido: ${intent.minReplicas} a ${intent.maxReplicas}).`,
    );
  }
  if (intent.minReplicas > intent.maxReplicas) {
    return deny(Rule.HPA, 'O mínimo de réplicas do HPA não pode ser maior do que o máximo.');
  }
  const { hpaMinCpuUtilization: low, hpaMaxCpuUtilization: high } = policy;
  if (intent.cpuUtilization < low || intent.cpuUtilization > high) {
    return deny(
      Rule.HPA,
      `O objetivo de CPU do HPA tem de estar entre ${low} % e ${high} % (pedido: ${intent.cpuUtilization} %).`,
    );
  }
  return ALLOW;
}

function checkLimitRange(
  intent: Extract<ChangeIntent, { action: 'limit_range' }>,
  state: NamespaceState,
  policy: Policy,
): Verdict {
  const defaultRequest = parse(intent.defaultRequest, 'pedido por omissão');
  if (typeof defaultRequest === 'string') return deny(Rule.CPU_MEMORY, defaultRequest);
  const defaultLimit = parse(intent.defaultLimit, 'limite por omissão');
  if (typeof defaultLimit === 'string') return deny(Rule.CPU_MEMORY, defaultLimit);
  const max = parse(intent.max, 'máximo');
  if (typeof max === 'string') return deny(Rule.CPU_MEMORY, max);
  const problem =
    aboveMax(defaultRequest, policy, 'pedido por omissão') ??
    aboveMax(defaultLimit, policy, 'limite por omissão') ??
    aboveMax(max, policy, 'máximo') ??
    requestsAboveLimits(defaultRequest, defaultLimit) ??
    requestsAboveLimits(defaultLimit, max);
  if (problem) return deny(Rule.CPU_MEMORY, problem);
  // A maximum below what a component already uses would stop it from starting again.
  const largest = largestLimit(state);
  if (max.cpu !== undefined && max.cpu < largest.cpu) {
    return deny(
      Rule.CPU_MEMORY,
      `O máximo de CPU (${formatCpu(max.cpu)}) impediria componentes atuais de arrancar (há limites de ${formatCpu(largest.cpu)}).`,
    );
  }
  if (max.memory !== undefined && max.memory < largest.memory) {
    return deny(
      Rule.CPU_MEMORY,
      `O máximo de memória (${formatMemory(max.memory)}) impediria componentes atuais de arrancar (há limites de ${formatMemory(largest.memory)}).`,
    );
  }
  return ALLOW;
}

function checkQuota(
  intent: Extract<ChangeIntent, { action: 'resource_quota' }>,
  state: NamespaceState,
): Verdict {
  const requests = parse(intent.requests, 'pedidos');
  if (typeof requests === 'string') return deny(Rule.CPU_MEMORY, requests);
  const limits = parse(intent.limits, 'limites');
  if (typeof limits === 'string') return deny(Rule.CPU_MEMORY, limits);
  // A quota below the current use blocks new pods, so updates and scaling would stop working.
  const used = { requests: usage(state, 'requests'), limits: usage(state, 'limits') };
  for (const [kind, asked, now] of [
    ['pedidos', requests, used.requests],
    ['limites', limits, used.limits],
  ] as const) {
    if (asked.cpu !== undefined && asked.cpu < now.cpu) {
      return deny(
        Rule.CPU_MEMORY,
        `A quota de CPU (${kind}: ${formatCpu(asked.cpu)}) fica abaixo do que o namespace já usa (${formatCpu(now.cpu)}).`,
      );
    }
    if (asked.memory !== undefined && asked.memory < now.memory) {
      return deny(
        Rule.CPU_MEMORY,
        `A quota de memória (${kind}: ${formatMemory(asked.memory)}) fica abaixo do que o namespace já usa (${formatMemory(now.memory)}).`,
      );
    }
  }
  const pods = state.pods.filter((p) => p.phase === 'Running' || p.phase === 'Pending').length;
  if (intent.pods !== undefined && intent.pods < pods) {
    return deny(
      Rule.CPU_MEMORY,
      `A quota de pods (${intent.pods}) fica abaixo dos ${pods} pods atuais.`,
    );
  }
  return ALLOW;
}

function checkTraffic(
  intent: Extract<ChangeIntent, { action: 'allow_traffic' }>,
  state: NamespaceState,
): Verdict {
  // Policies are only ever added, Ingress-only and with a name of their own: they can open a
  // path but never close one, so the Ingress → api-gateway path and the orchestrator's access to
  // the Kubernetes API (egress) stay as they are.
  const components = new Set([
    ...state.deployments.map((d) => d.name),
    ...state.statefulSets.map((s) => s.name),
  ]);
  for (const name of [intent.target, ...intent.from]) {
    if (!components.has(name)) {
      return deny(Rule.NETWORK, `«${name}» não é um componente do namespace ${state.namespace}.`);
    }
  }
  if (intent.from.includes(intent.target)) {
    return deny(
      Rule.NETWORK,
      'Um componente não precisa de autorização para falar consigo próprio.',
    );
  }
  return ALLOW;
}

/** Compares an intent with the rules of Tabela 3 (RF03). Queries and clarifications pass. */
export function evaluate(intent: Intent, state: NamespaceState, policy: Policy): Verdict {
  switch (intent.action) {
    case 'forbidden':
      return deny(
        intent.operation === 'other' ? Rule.RESOURCES : Rule.FORBIDDEN,
        FORBIDDEN_REASONS[intent.operation],
      );
    case 'scale':
      return checkScale(intent, state, policy);
    case 'set_resources':
      return checkResources(intent, state, policy);
    case 'autoscale':
      return checkAutoscale(intent, state, policy);
    case 'limit_range':
      return checkLimitRange(intent, state, policy);
    case 'resource_quota':
      return checkQuota(intent, state);
    case 'allow_traffic':
      return checkTraffic(intent, state);
    case 'query':
    case 'clarify':
      return ALLOW;
  }
}
