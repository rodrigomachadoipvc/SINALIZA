import type { NamespaceState } from '../cluster/cluster.js';
import type { Policy } from '../config.js';

export const POLICY: Policy = {
  minReplicas: 1,
  maxReplicas: 5,
  maxCpuMillis: 1000,
  maxMemoryBytes: 1024 ** 3,
  hpaMinCpuUtilization: 50,
  hpaMaxCpuUtilization: 90,
  managedDeployments: [
    'api-gateway',
    'identity-service',
    'occurrence-service',
    'municipal-service',
  ],
};

const resources = (cpu: string, memory: string, limitCpu: string, limitMemory: string) => ({
  requests: { cpu, memory },
  limits: { cpu: limitCpu, memory: limitMemory },
});

/** A namespace like the one the chart installs (trimmed). */
export function state(): NamespaceState {
  return {
    namespace: 'sinaliza',
    deployments: [
      {
        name: 'api-gateway',
        replicas: 1,
        readyReplicas: 1,
        container: 'api-gateway',
        resources: resources('100m', '128Mi', '500m', '256Mi'),
      },
      {
        name: 'occurrence-service',
        replicas: 2,
        readyReplicas: 2,
        container: 'occurrence-service',
        resources: resources('100m', '192Mi', '500m', '512Mi'),
      },
      {
        name: 'municipal-service',
        replicas: 1,
        readyReplicas: 1,
        container: 'municipal-service',
        resources: resources('50m', '128Mi', '500m', '256Mi'),
      },
      {
        name: 'ai-orchestrator',
        replicas: 1,
        readyReplicas: 1,
        container: 'ai-orchestrator',
        resources: resources('50m', '128Mi', '300m', '256Mi'),
      },
    ],
    statefulSets: [{ name: 'postgres', replicas: 1, readyReplicas: 1 }],
    hpas: [
      {
        name: 'api-gateway',
        target: 'api-gateway',
        minReplicas: 1,
        maxReplicas: 3,
        cpuUtilization: 70,
        currentReplicas: 1,
        currentCpuUtilization: 12,
      },
    ],
    pods: [
      {
        name: 'api-gateway-abc',
        component: 'api-gateway',
        phase: 'Running',
        ready: true,
        restarts: 0,
        containers: [resources('100m', '128Mi', '500m', '256Mi')],
      },
      {
        name: 'postgres-0',
        component: 'postgres',
        phase: 'Running',
        ready: true,
        restarts: 0,
        containers: [resources('100m', '256Mi', '1', '1Gi')],
      },
      {
        name: 'occurrence-service-xyz',
        component: 'occurrence-service',
        phase: 'Running',
        ready: false,
        restarts: 4,
        reason: 'CrashLoopBackOff',
        containers: [resources('100m', '192Mi', '500m', '512Mi')],
      },
    ],
    networkPolicies: [
      { name: 'default-deny-ingress', from: [] },
      { name: 'allow-to-identity-service', target: 'identity-service', from: ['api-gateway'] },
    ],
    limitRanges: [],
    resourceQuotas: [],
  };
}
