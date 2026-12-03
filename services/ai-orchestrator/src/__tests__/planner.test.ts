import { describe, expect, it } from 'vitest';

import { buildPlan, LIMIT_RANGE_NAME, policyName } from '../plan/planner.js';
import { state } from './fixtures.js';

describe('planner', () => {
  it('patches the replicas of a Deployment without autoscaling', () => {
    const plan = buildPlan({ action: 'scale', target: 'occurrence-service', replicas: 4 }, state());
    expect(plan.changes).toEqual([
      { what: 'Réplicas do occurrence-service', before: '2', after: '4' },
    ]);
    expect(plan.operations).toEqual([
      {
        type: 'patch',
        target: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          metadata: { name: 'occurrence-service', namespace: 'sinaliza' },
        },
        body: { spec: { replicas: 4 } },
      },
    ]);
  });

  it('moves the HPA minimum when the Deployment has autoscaling', () => {
    const plan = buildPlan({ action: 'scale', target: 'api-gateway', replicas: 4 }, state());
    expect(plan.summary).toContain('mínimo do HPA passa a 4 réplicas e o máximo a 4');
    const [op] = plan.operations;
    expect(op?.type).toBe('apply');
    if (op?.type !== 'apply') return;
    expect(op.manifest.kind).toBe('HorizontalPodAutoscaler');
    expect(op.manifest.metadata).toEqual({ name: 'api-gateway', namespace: 'sinaliza' });
    expect(op.manifest.spec).toMatchObject({ minReplicas: 4, maxReplicas: 4 });
  });

  it('changes only the given resources of the main container', () => {
    const plan = buildPlan(
      { action: 'set_resources', target: 'occurrence-service', limits: { cpu: '1' } },
      state(),
    );
    expect(plan.changes).toEqual([
      {
        what: 'Limites do occurrence-service',
        before: 'CPU 500m, memória 512Mi',
        after: 'CPU 1, memória 512Mi',
      },
    ]);
    const [op] = plan.operations;
    expect(op?.type === 'patch' && op.body).toEqual({
      spec: {
        template: {
          spec: {
            containers: [{ name: 'occurrence-service', resources: { limits: { cpu: '1' } } }],
          },
        },
      },
    });
  });

  it('creates labelled objects of its own for new HPAs, LimitRanges and NetworkPolicies', () => {
    const hpa = buildPlan(
      {
        action: 'autoscale',
        target: 'municipal-service',
        minReplicas: 1,
        maxReplicas: 4,
        cpuUtilization: 70,
      },
      state(),
    ).operations[0];
    expect(hpa?.type === 'apply' && hpa.manifest.metadata.labels).toMatchObject({
      'app.kubernetes.io/managed-by': 'sinaliza-ai-orchestrator',
    });

    const limits = buildPlan(
      { action: 'limit_range', defaultRequest: { cpu: '100m' }, defaultLimit: { cpu: '500m' } },
      state(),
    ).operations[0];
    expect(limits?.type === 'apply' && limits.manifest).toMatchObject({
      kind: 'LimitRange',
      metadata: { name: LIMIT_RANGE_NAME },
      spec: {
        limits: [{ type: 'Container', default: { cpu: '500m' }, defaultRequest: { cpu: '100m' } }],
      },
    });

    const policy = buildPlan(
      { action: 'allow_traffic', target: 'municipal-service', from: ['api-gateway'], port: 3000 },
      state(),
    ).operations[0];
    expect(policy?.type === 'apply' && policy.manifest).toMatchObject({
      kind: 'NetworkPolicy',
      metadata: { name: 'ai-allow-api-gateway-to-municipal-service' },
      spec: {
        policyTypes: ['Ingress'],
        ingress: [{ ports: [{ protocol: 'TCP', port: 3000 }] }],
      },
    });
  });

  it('keeps NetworkPolicy names within 63 characters', () => {
    const name = policyName('notification-service', [
      'api-gateway',
      'identity-service',
      'occurrence-service',
    ]);
    expect(name.length).toBeLessThanOrEqual(63);
  });
});
