import type { NamespaceState, ResourceValues } from '../cluster/cluster.js';
import type { Intent } from '../intent/intent.schema.js';

type Query = Extract<Intent, { action: 'query' }>;

const podCount = (n: number): string => `${n} ${n === 1 ? 'pod' : 'pods'}`;

function resources(values: ResourceValues): string {
  const parts = [values.cpu && `CPU ${values.cpu}`, values.memory && `memória ${values.memory}`];
  return parts.filter(Boolean).join(' e ') || 'nada definido';
}

function replicas(state: NamespaceState, target?: string): string {
  const lines: string[] = [];
  for (const d of state.deployments) {
    if (target && d.name !== target) continue;
    const hpa = state.hpas.find((h) => h.target === d.name);
    const auto = hpa
      ? ` (autoscaling de ${hpa.minReplicas} a ${hpa.maxReplicas}, CPU alvo ${hpa.cpuUtilization ?? '-'} %)`
      : '';
    lines.push(`${d.name}: ${d.readyReplicas} de ${d.replicas} réplicas prontas${auto}.`);
  }
  for (const s of state.statefulSets) {
    if (target && s.name !== target) continue;
    lines.push(`${s.name}: ${s.readyReplicas} de ${s.replicas} réplicas prontas (StatefulSet).`);
  }
  return lines.join('\n');
}

function pods(state: NamespaceState, target?: string, onlyProblems?: boolean): string {
  const selected = state.pods.filter((p) => !target || p.component === target);
  const problems = selected.filter((p) => p.restarts > 0 || !p.ready);
  if (onlyProblems) {
    if (problems.length === 0) {
      return `Nenhum pod está a reiniciar nem com problemas (${podCount(selected.length)} no total).`;
    }
    const lines = problems.map(
      (p) =>
        `${p.name}: ${p.restarts} reinícios, ${p.ready ? 'pronto' : 'não está pronto'}${p.reason ? ` (${p.reason})` : ''}.`,
    );
    return [
      `${problems.length === 1 ? 'Há 1 pod' : `Há ${problems.length} pods`} com problemas:`,
      ...lines,
    ].join('\n');
  }
  const lines = selected.map(
    (p) =>
      `${p.name}: ${p.phase}, ${p.ready ? 'pronto' : 'não está pronto'}, ${p.restarts} reinícios.`,
  );
  return [`${podCount(selected.length)} no total:`, ...lines].join('\n');
}

function resourceLines(state: NamespaceState, target?: string): string {
  return state.deployments
    .filter((d) => !target || d.name === target)
    .map(
      (d) =>
        `${d.name}: pede ${resources(d.resources.requests)}; limite de ${resources(d.resources.limits)}.`,
    )
    .join('\n');
}

function autoscaling(state: NamespaceState, target?: string): string {
  const hpas = state.hpas.filter((h) => !target || h.target === target);
  if (hpas.length === 0) {
    return target ? `O ${target} não tem autoscaling.` : 'Nenhum serviço tem autoscaling.';
  }
  return hpas
    .map(
      (h) =>
        `${h.target}: de ${h.minReplicas} a ${h.maxReplicas} réplicas, CPU alvo ${h.cpuUtilization ?? '-'} % (agora ${h.currentReplicas} réplicas${h.currentCpuUtilization === undefined ? '' : `, CPU ${h.currentCpuUtilization} %`}).`,
    )
    .join('\n');
}

function network(state: NamespaceState, target?: string): string {
  const policies = state.networkPolicies.filter((p) => !target || p.target === target);
  if (policies.length === 0) return 'Não há NetworkPolicies para este componente.';
  return policies
    .map((p) =>
      p.target === undefined
        ? `${p.name}: aplica-se a todos os pods (bloqueia o que não for permitido).`
        : `${p.name}: o ${p.target} aceita ligações de ${p.from.join(', ') || 'ninguém'}.`,
    )
    .join('\n');
}

function quotas(state: NamespaceState): string {
  const lines = [
    ...state.limitRanges.map(
      (l) =>
        `LimitRange ${l.name}: pedidos por omissão ${resources(l.defaultRequest)}; limites por omissão ${resources(l.defaultLimit)}.`,
    ),
    ...state.resourceQuotas.map(
      (q) =>
        `ResourceQuota ${q.name}: ${Object.entries(q.hard)
          .map(([k, v]) => `${k} ${q.used[k] ?? '0'} de ${v}`)
          .join(', ')}.`,
    ),
  ];
  return lines.length > 0 ? lines.join('\n') : 'O namespace não tem LimitRange nem ResourceQuota.';
}

/** Answers a question about the namespace in Portuguese, from the cluster's own data (RF07). */
export function answer(query: Query, state: NamespaceState): string {
  const { target } = query;
  const known =
    !target ||
    state.deployments.some((d) => d.name === target) ||
    state.statefulSets.some((s) => s.name === target);
  if (!known) return `Não encontrei o componente «${target}» no namespace ${state.namespace}.`;
  switch (query.subject) {
    case 'replicas':
      return replicas(state, target);
    case 'pods':
      return pods(state, target, query.onlyProblems);
    case 'resources':
      return resourceLines(state, target);
    case 'autoscaling':
      return autoscaling(state, target);
    case 'network':
      return network(state, target);
    case 'quotas':
      return quotas(state);
  }
}
