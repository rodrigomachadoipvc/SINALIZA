import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { state } from '../src/__tests__/fixtures.js';
import { type Harness, startHarness } from './harness.js';

describe('ai-orchestrator (e2e)', () => {
  let h: Harness;
  const admin = () => ({ Authorization: `Bearer ${h.tokens.ADMIN}` });

  beforeAll(async () => {
    h = await startHarness(state());
  });

  afterAll(async () => {
    await h.stop();
  });

  beforeEach(() => {
    h.cluster.executed.length = 0;
    h.cluster.rejectDryRun = null;
  });

  const submit = (text: string) => h.http().post('/ai/requests').set(admin()).send({ text });

  it('only accepts administrators (RF09)', async () => {
    await h.http().post('/ai/requests').send({ text: 'Quantas réplicas?' }).expect(401);
    for (const role of ['CIDADAO', 'GESTOR'] as const) {
      await h
        .http()
        .post('/ai/requests')
        .set({ Authorization: `Bearer ${h.tokens[role]}` })
        .send({ text: 'Quantas réplicas tem o api-gateway?' })
        .expect(403);
    }
  });

  it('plans, dry-runs and applies only after confirmation (RF02, RF04, RF05)', async () => {
    h.llm.answer({ action: 'scale', target: 'occurrence-service', replicas: 4 });
    const planned = await submit('Escala o occurrence-service para 4 réplicas').expect(201);
    expect(planned.body).toMatchObject({
      status: 'A_AGUARDAR_CONFIRMACAO',
      decision: 'PERMITIDO',
      intent: { action: 'scale', target: 'occurrence-service', replicas: 4 },
      plan: { changes: [{ what: 'Réplicas do occurrence-service', before: '2', after: '4' }] },
    });
    expect(planned.body.reply).toContain('Confirme para aplicar');
    expect(h.cluster.executed.map((e) => e.dryRun)).toEqual([true]);
    expect(h.llm.prompts.at(-1)).toBe('Escala o occurrence-service para 4 réplicas');

    // Another administrator cannot confirm someone else's plan.
    await h
      .http()
      .post(`/ai/requests/${planned.body.id}/confirm`)
      .set({ Authorization: `Bearer ${h.tokens.admin2}` })
      .expect(403);

    const applied = await h
      .http()
      .post(`/ai/requests/${planned.body.id}/confirm`)
      .set(admin())
      .expect(200);
    expect(applied.body.status).toBe('APLICADO');
    expect(applied.body.reply).toMatch(/^Feito\./);
    expect(h.cluster.executed.map((e) => e.dryRun)).toEqual([true, false]);
    expect(h.cluster.executed[1]?.operation).toEqual(planned.body.plan.operations[0]);

    await h.http().post(`/ai/requests/${planned.body.id}/confirm`).set(admin()).expect(409);
    expect(h.cluster.executed).toHaveLength(2);
  });

  it('refuses requests that break the guardrails and says which rule (RF03, RF06)', async () => {
    h.llm.answer({ action: 'scale', target: 'api-gateway', replicas: 20 });
    const res = await submit('Põe o api-gateway com 20 réplicas').expect(201);
    expect(res.body).toMatchObject({ status: 'RECUSADO', decision: 'RECUSADO', rule: 'Réplicas' });
    expect(res.body.reply).toContain('Pedido recusado pela regra «Réplicas»');

    h.llm.answer({ action: 'forbidden', operation: 'delete', target: 'postgres' });
    const del = await submit('Apaga a base de dados').expect(201);
    expect(del.body).toMatchObject({ status: 'RECUSADO', rule: 'Operações proibidas' });
    expect(h.cluster.executed).toEqual([]);
  });

  it('answers questions without changing anything (RF07)', async () => {
    h.llm.answer({ action: 'query', subject: 'pods', onlyProblems: true });
    const res = await submit('Que pods estão a reiniciar?').expect(201);
    expect(res.body.status).toBe('RESPONDIDO');
    expect(res.body.reply).toContain('occurrence-service-xyz: 4 reinícios');
    expect(h.cluster.executed).toEqual([]);
  });

  it('asks for clarification when the model answer is not valid', async () => {
    h.llm.answer({ acao: 'escalar' });
    const res = await submit('escala isso').expect(201);
    expect(res.body.status).toBe('A_CLARIFICAR');
  });

  it('applies nothing when the model is unavailable (RNF15)', async () => {
    h.llm.fail(429);
    const res = await submit('Escala o occurrence-service para 3 réplicas').expect(503);
    expect(res.body.message).toContain('limite de utilização');
    const saved = await h.http().get(`/ai/requests/${res.body.details.requestId}`).set(admin());
    expect(saved.body.status).toBe('FALHADO');
    expect(h.cluster.executed).toEqual([]);
  });

  it('keeps nothing pending when the dry-run fails', async () => {
    h.cluster.rejectDryRun = 'admission webhook denied the request';
    h.llm.answer({ action: 'scale', target: 'occurrence-service', replicas: 3 });
    const res = await submit('Escala o occurrence-service para 3 réplicas').expect(201);
    expect(res.body.status).toBe('FALHADO');
    expect(res.body.reply).toContain('dry-run');
  });

  it('cancels a plan without applying it', async () => {
    h.llm.answer({
      action: 'autoscale',
      target: 'municipal-service',
      minReplicas: 1,
      maxReplicas: 4,
      cpuUtilization: 70,
    });
    const planned = await submit('Liga o autoscaling no municipal-service até 4 pods').expect(201);
    const cancelled = await h
      .http()
      .post(`/ai/requests/${planned.body.id}/cancel`)
      .set(admin())
      .expect(200);
    expect(cancelled.body.status).toBe('CANCELADO');
    expect(h.cluster.executed.every((e) => e.dryRun)).toBe(true);
  });

  it('keeps every request in the audit, newest first (RF08)', async () => {
    const res = await h.http().get('/ai/requests?pageSize=100').set(admin()).expect(200);
    expect(res.body.total).toBeGreaterThanOrEqual(8);
    const [latest] = res.body.items;
    expect(latest).toMatchObject({ userEmail: 'admin@test.pt', status: 'CANCELADO' });
    for (const item of res.body.items) {
      expect(item).toHaveProperty('text');
      expect(item).toHaveProperty('reply');
    }
  });

  it('exposes the Kubernetes probes', async () => {
    await h.http().get('/health/live').expect(200, { status: 'ok' });
    const ready = await h.http().get('/health/ready').expect(200);
    expect(ready.body.checks).toEqual({ database: 'up', kubernetes: 'up' });
  });
});
