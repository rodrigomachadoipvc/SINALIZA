// What the orchestrator knows about the namespace, and the two things it can do there.

export interface ResourceValues {
  cpu?: string | undefined;
  memory?: string | undefined;
}

export interface ContainerResources {
  requests: ResourceValues;
  limits: ResourceValues;
}

export interface DeploymentState {
  name: string;
  replicas: number;
  readyReplicas: number;
  /** The main container (the one named after the Deployment, or the first). */
  container: string;
  resources: ContainerResources;
}

export interface StatefulSetState {
  name: string;
  replicas: number;
  readyReplicas: number;
}

export interface HpaState {
  name: string;
  /** Name of the Deployment it scales. */
  target: string;
  minReplicas: number;
  maxReplicas: number;
  cpuUtilization?: number | undefined;
  currentReplicas: number;
  currentCpuUtilization?: number | undefined;
}

export interface PodState {
  name: string;
  /** `app.kubernetes.io/name` label. */
  component?: string | undefined;
  phase: string;
  ready: boolean;
  restarts: number;
  /** Why a container is waiting or last terminated (CrashLoopBackOff, OOMKilled, ...). */
  reason?: string | undefined;
  containers: ContainerResources[];
}

export interface NetworkPolicyState {
  name: string;
  /** Component the policy applies to; undefined when it selects every pod. */
  target?: string | undefined;
  /** Components (or `namespace:<name>`) allowed in. */
  from: string[];
}

export interface LimitRangeState {
  name: string;
  defaultLimit: ResourceValues;
  defaultRequest: ResourceValues;
  max: ResourceValues;
}

export interface ResourceQuotaState {
  name: string;
  hard: Record<string, string>;
  used: Record<string, string>;
}

export interface NamespaceState {
  namespace: string;
  deployments: DeploymentState[];
  statefulSets: StatefulSetState[];
  hpas: HpaState[];
  pods: PodState[];
  networkPolicies: NetworkPolicyState[];
  limitRanges: LimitRangeState[];
  resourceQuotas: ResourceQuotaState[];
}

/** A Kubernetes object in plain JSON (the body sent to the API). */
export interface Manifest {
  apiVersion: string;
  kind: string;
  metadata: { name: string; namespace: string; labels?: Record<string, string> };
  [field: string]: unknown;
}

/**
 * One call to the Kubernetes API. `patch`: strategic merge patch of an existing object (only the
 * fields in `body` change). `apply`: server-side apply of a whole object (created when missing).
 * There is no delete: the orchestrator cannot remove anything.
 */
export type Operation =
  | { type: 'patch'; target: Manifest; body: Record<string, unknown> }
  | { type: 'apply'; manifest: Manifest };

export class ClusterError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Access to the namespace. Implemented with @kubernetes/client-node (KubeCluster). */
export abstract class Cluster {
  abstract snapshot(): Promise<NamespaceState>;
  /** Runs the operation; with `dryRun` the API server validates it and changes nothing. */
  abstract execute(operation: Operation, dryRun: boolean): Promise<void>;
  /** True when the Kubernetes API answers (readiness). */
  abstract ping(): Promise<boolean>;
}
