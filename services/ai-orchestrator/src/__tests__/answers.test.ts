import { describe, expect, it } from 'vitest';

import { answer } from '../requests/answers.js';
import { state } from './fixtures.js';

describe('answers to questions about the cluster', () => {
  it('tells how many replicas a service has', () => {
    expect(answer({ action: 'query', subject: 'replicas', target: 'api-gateway' }, state())).toBe(
      'api-gateway: 1 de 1 réplicas prontas (autoscaling de 1 a 3, CPU alvo 70 %).',
    );
  });

  it('lists the pods that restart', () => {
    const text = answer({ action: 'query', subject: 'pods', onlyProblems: true }, state());
    expect(text).toContain('Há 1 pod com problemas');
    expect(text).toContain(
      'occurrence-service-xyz: 4 reinícios, não está pronto (CrashLoopBackOff).',
    );
  });

  it('says when a component does not exist', () => {
    expect(answer({ action: 'query', subject: 'replicas', target: 'xpto' }, state())).toBe(
      'Não encontrei o componente «xpto» no namespace sinaliza.',
    );
  });
});
