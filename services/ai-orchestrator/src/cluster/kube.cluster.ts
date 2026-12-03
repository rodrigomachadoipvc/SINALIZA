import { Inject, Injectable } from '@nestjs/common';
import {
  ApiException,
  AppsV1Api,
  AutoscalingV2Api,
  CoreV1Api,
  KubeConfig,
  KubernetesObjectApi,
  NetworkingV1Api,
  PatchStrategy,
  type V1Container,
  type V1LabelSelector,
  type V1NetworkPolicyPeer,
} from '@kubernetes/client-node';

import { ORCHESTRATOR_CONFIG, type OrchestratorConfig } from '../config.js';
import {
  Cluster,
  ClusterError,
  type ContainerResources,
  type NamespaceState,
  type Operation,
  type PodState,
  type ResourceValues,
} from './cluster.js';

/** Shown in `managedFields`, so `kubectl get -o yaml` tells which fields the orchestrator set. */
export const FIELD_MANAGER = 'sinaliza-ai-orchestrator';

const NAME_LABEL = 'app.kubernetes.io/name';

function values(map: Record<string, string> | undefined): ResourceValues {
  return { cpu: map?.cpu, memory: map?.memory };
}

function resourcesOf(container: V1Container | undefined): ContainerResources {
  return {
    requests: values(container?.resources?.requests),
    limits: values(container?.resources?.limits),
  };
}

function componentOf(selector: V1LabelSelector | undefined): string | undefined {
  return selector?.matchLabels?.[NAME_LABEL];
}

function peerName(peer: V1NetworkPolicyPeer): string {
  const pod = componentOf(peer.podSelector);
  if (pod) return pod;
  const ns = peer.namespaceSelector?.matchLabels?.['kubernetes.io/metadata.name'];
  return ns ? `namespace:${ns}` : 'qualquer pod';
}

/** Turns an API error into a short message (the API's own text when it sends one). */
function toClusterError(error: unknown): ClusterError {
  if (error instanceof ApiException) {
    let message = `a API do Kubernetes respondeu ${error.code}`;
    try {
      const body = (typeof error.body === 'string' ? JSON.parse(error.body) : error.body) as {
        message?: unknown;
      };
      if (typeof body?.message === 'string') message = body.message;
    } catch {
      // keep the generic message
    }
    return new ClusterError(message, error.code);
  }
  return new ClusterError(error instanceof Error ? error.message : String(error));
}

/**
 * The cluster through the official client. Inside the pod it authenticates with the
 * ServiceAccount token (Role limited to the namespace, RNF13); outside, with the local kubeconfig.
 */
@Injectable()
export class KubeCluster extends Cluster {
  private readonly namespace: string;
  private readonly apps: AppsV1Api;
  private readonly core: CoreV1Api;
  private readonly autoscaling: AutoscalingV2Api;
  private readonly networking: NetworkingV1Api;
  private readonly objects: KubernetesObjectApi;

  constructor(@Inject(ORCHESTRATOR_CONFIG) config: OrchestratorConfig) {
    super();
    this.namespace = config.namespace;
    const kc = new KubeConfig();
    kc.loadFromDefault();
    this.apps = kc.makeApiClient(AppsV1Api);
    this.core = kc.makeApiClient(CoreV1Api);
    this.autoscaling = kc.makeApiClient(AutoscalingV2Api);
    this.networking = kc.makeApiClient(NetworkingV1Api);
    this.objects = KubernetesObjectApi.makeApiClient(kc);
  }

  async ping(): Promise<boolean> {
    try {
      await this.apps.listNamespacedDeployment({ namespace: this.namespace, limit: 1 });
      return true;
    } catch {
      return false;
    }
  }

  async snapshot(): Promise<NamespaceState> {
    const namespace = this.namespace;
    try {
      const [deployments, statefulSets, hpas, pods, policies, limitRanges, quotas] =
        await Promise.all([
          this.apps.listNamespacedDeployment({ namespace }),
          this.apps.listNamespacedStatefulSet({ namespace }),
          this.autoscaling.listNamespacedHorizontalPodAutoscaler({ namespace }),
          this.core.listNamespacedPod({ namespace }),
          this.networking.listNamespacedNetworkPolicy({ namespace }),
          this.core.listNamespacedLimitRange({ namespace }),
          this.core.listNamespacedResourceQuota({ namespace }),
        ]);

      return {
        namespace,
        deployments: deployments.items.map((d) => {
          const name = d.metadata?.name ?? '';
          const containers = d.spec?.template.spec?.containers ?? [];
          const main = containers.find((c) => c.name === name) ?? containers[0];
          return {
            name,
            replicas: d.spec?.replicas ?? 1,
            readyReplicas: d.status?.readyReplicas ?? 0,
            container: main?.name ?? name,
            resources: resourcesOf(main),
          };
        }),
        statefulSets: statefulSets.items.map((s) => ({
          name: s.metadata?.name ?? '',
          replicas: s.spec?.replicas ?? 1,
          readyReplicas: s.status?.readyReplicas ?? 0,
        })),
        hpas: hpas.items.map((h) => {
          const cpu = h.spec?.metrics?.find((m) => m.resource?.name === 'cpu');
          const current = h.status?.currentMetrics?.find((m) => m.resource?.name === 'cpu');
          return {
            name: h.metadata?.name ?? '',
            target: h.spec?.scaleTargetRef.name ?? '',
            minReplicas: h.spec?.minReplicas ?? 1,
            maxReplicas: h.spec?.maxReplicas ?? 1,
            cpuUtilization: cpu?.resource?.target.averageUtilization,
            currentReplicas: h.status?.currentReplicas ?? 0,
            currentCpuUtilization: current?.resource?.current.averageUtilization,
          };
        }),
        pods: pods.items.map((p): PodState => {
          const statuses = p.status?.containerStatuses ?? [];
          const waiting = statuses.find((s) => s.state?.waiting?.reason)?.state?.waiting?.reason;
          const terminated = statuses.find((s) => s.lastState?.terminated?.reason)?.lastState
            ?.terminated?.reason;
          return {
            name: p.metadata?.name ?? '',
            component: p.metadata?.labels?.[NAME_LABEL],
            phase: p.status?.phase ?? 'Unknown',
            ready: statuses.length > 0 && statuses.every((s) => s.ready),
            restarts: statuses.reduce((sum, s) => sum + s.restartCount, 0),
            reason: waiting ?? terminated,
            containers: (p.spec?.containers ?? []).map(resourcesOf),
          };
        }),
        networkPolicies: policies.items.map((n) => ({
          name: n.metadata?.name ?? '',
          target: componentOf(n.spec?.podSelector),
          from: (n.spec?.ingress ?? []).flatMap((rule) => (rule._from ?? []).map(peerName)),
        })),
        limitRanges: limitRanges.items.map((l) => {
          const container = l.spec?.limits.find((x) => x.type === 'Container');
          return {
            name: l.metadata?.name ?? '',
            defaultLimit: values(container?._default),
            defaultRequest: values(container?.defaultRequest),
            max: values(container?.max),
          };
        }),
        resourceQuotas: quotas.items.map((q) => ({
          name: q.metadata?.name ?? '',
          hard: q.spec?.hard ?? {},
          used: q.status?.used ?? {},
        })),
      };
    } catch (error) {
      throw toClusterError(error);
    }
  }

  async execute(operation: Operation, dryRun: boolean): Promise<void> {
    const dry = dryRun ? 'All' : undefined;
    try {
      if (operation.type === 'patch') {
        await this.objects.patch(
          { ...operation.body, ...operation.target },
          undefined,
          dry,
          FIELD_MANAGER,
          undefined,
          PatchStrategy.StrategicMergePatch,
        );
      } else {
        // Server-side apply creates the object or updates it; force takes over fields last set
        // by Helm, so the change made by the administrator wins until the next helm upgrade.
        await this.objects.patch(
          operation.manifest,
          undefined,
          dry,
          FIELD_MANAGER,
          true,
          PatchStrategy.ServerSideApply,
        );
      }
    } catch (error) {
      throw toClusterError(error);
    }
  }
}
