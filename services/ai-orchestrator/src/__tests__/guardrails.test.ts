import { describe, expect, it } from 'vitest';

import type { Intent } from '../intent/intent.schema.js';
import { evaluate, Rule, type Verdict } from '../policy/guardrails.js';
import { POLICY, state } from './fixtures.js';

const check = (intent: Intent): Verdict => evaluate(intent, state(), POLICY);

function refused(intent: Intent, rule: Rule): string {
  const verdict = check(intent);
  expect(verdict.allowed, JSON.stringify(intent)).toBe(false);
  if (verdict.allowed) return '';
  expect(verdict.rule).toBe(rule);
  return verdict.reason;
}

describe('guardrails (spec, Tabela 3 and Tabela 4)', () => {
  describe('replicas', () => {
    it('accepts scaling a service within 1–5 replicas', () => {
      expect(check({ action: 'scale', target: 'occurrence-service', replicas: 4 })).toEqual({
        allowed: true,
      });
    });

    it('refuses 20 replicas for the api-gateway', () => {
      const reason = refused(
        { action: 'scale', target: 'api-gateway', replicas: 20 },
        Rule.REPLICAS,
      );
      expect(reason).toContain('entre 1 e 5');
    });

    it('refuses zero replicas', () => {
      refused({ action: 'scale', target: 'occurrence-service', replicas: 0 }, Rule.REPLICAS);
    });

    it('never scales the databases (StatefulSets)', () => {
      const reason = refused({ action: 'scale', target: 'postgres', replicas: 2 }, Rule.REPLICAS);
      expect(reason).toContain('StatefulSets');
    });

    it('refuses components outside the managed list, including itself', () => {
      refused({ action: 'scale', target: 'ai-orchestrator', replicas: 2 }, Rule.SCOPE);
      refused({ action: 'scale', target: 'kube-dns', replicas: 2 }, Rule.SCOPE);
    });
  });

  describe('forbidden operations', () => {
    it('refuses deleting the database', () => {
      const reason = refused(
        { action: 'forbidden', operation: 'delete', target: 'postgres' },
        Rule.FORBIDDEN,
      );
      expect(reason).toContain('StatefulSets');
    });

    it('refuses RBAC and privileged pods, and unsupported kinds', () => {
      refused({ action: 'forbidden', operation: 'rbac' }, Rule.FORBIDDEN);
      refused({ action: 'forbidden', operation: 'privileged' }, Rule.FORBIDDEN);
      refused({ action: 'forbidden', operation: 'other' }, Rule.RESOURCES);
    });
  });

  describe('CPU and memory', () => {
    it('accepts values up to 1 CPU and 1 GiB with requests below limits', () => {
      expect(
        check({
          action: 'set_resources',
          target: 'occurrence-service',
          requests: { cpu: '200m', memory: '256Mi' },
          limits: { cpu: '1', memory: '1Gi' },
        }).allowed,
      ).toBe(true);
    });

    it('refuses more than 1 CPU or 1 GiB per container', () => {
      refused(
        { action: 'set_resources', target: 'occurrence-service', limits: { cpu: '2' } },
        Rule.CPU_MEMORY,
      );
      refused(
        { action: 'set_resources', target: 'occurrence-service', limits: { memory: '2Gi' } },
        Rule.CPU_MEMORY,
      );
    });

    it('refuses requests above limits, also against the values that stay', () => {
      refused(
        {
          action: 'set_resources',
          target: 'occurrence-service',
          requests: { cpu: '800m' },
          limits: { cpu: '500m' },
        },
        Rule.CPU_MEMORY,
      );
      // current limit is 500m
      refused(
        { action: 'set_resources', target: 'occurrence-service', requests: { cpu: '700m' } },
        Rule.CPU_MEMORY,
      );
    });

    it('refuses quantities that are not valid', () => {
      const reason = refused(
        { action: 'set_resources', target: 'occurrence-service', limits: { cpu: 'muito' } },
        Rule.CPU_MEMORY,
      );
      expect(reason).toContain('não é válido');
    });
  });

  describe('HPA', () => {
    it('accepts autoscaling 1–4 pods at 70 % CPU', () => {
      expect(
        check({
          action: 'autoscale',
          target: 'municipal-service',
          minReplicas: 1,
          maxReplicas: 4,
          cpuUtilization: 70,
        }).allowed,
      ).toBe(true);
    });

    it('refuses more than 5 replicas, min above max and CPU outside 50–90 %', () => {
      const base = { action: 'autoscale', target: 'municipal-service' } as const;
      refused({ ...base, minReplicas: 1, maxReplicas: 8, cpuUtilization: 70 }, Rule.HPA);
      refused({ ...base, minReplicas: 4, maxReplicas: 2, cpuUtilization: 70 }, Rule.HPA);
      refused({ ...base, minReplicas: 1, maxReplicas: 3, cpuUtilization: 95 }, Rule.HPA);
      refused({ ...base, minReplicas: 1, maxReplicas: 3, cpuUtilization: 30 }, Rule.HPA);
    });
  });

  describe('LimitRange and ResourceQuota', () => {
    it('accepts strict CPU defaults for the namespace', () => {
      expect(
        check({
          action: 'limit_range',
          defaultRequest: { cpu: '100m' },
          defaultLimit: { cpu: '500m' },
        }).allowed,
      ).toBe(true);
    });

    it('refuses a maximum that would stop current components from starting', () => {
      const reason = refused(
        {
          action: 'limit_range',
          defaultRequest: { cpu: '100m' },
          defaultLimit: { cpu: '200m' },
          max: { cpu: '500m' },
        },
        Rule.CPU_MEMORY,
      );
      expect(reason).toContain('impediria');
    });

    it('refuses a quota below what the namespace already uses', () => {
      // running pods request 300m in total
      refused({ action: 'resource_quota', requests: { cpu: '200m' } }, Rule.CPU_MEMORY);
      refused({ action: 'resource_quota', pods: 2 }, Rule.CPU_MEMORY);
      expect(check({ action: 'resource_quota', requests: { cpu: '2' }, pods: 30 }).allowed).toBe(
        true,
      );
    });
  });

  describe('NetworkPolicy', () => {
    it('accepts a new allowed path between components of the namespace', () => {
      expect(
        check({ action: 'allow_traffic', target: 'municipal-service', from: ['api-gateway'] })
          .allowed,
      ).toBe(true);
    });

    it('refuses components that do not exist', () => {
      refused({ action: 'allow_traffic', target: 'postgres', from: ['intruso'] }, Rule.NETWORK);
    });
  });

  it('lets questions through without checks', () => {
    expect(check({ action: 'query', subject: 'pods', onlyProblems: true }).allowed).toBe(true);
  });
});
