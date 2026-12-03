import { describe, expect, it } from 'vitest';

import { parseIntent } from '../intent/intent.schema.js';
import { InterpreterService, systemPrompt } from '../intent/interpreter.service.js';
import type { Completion, LlmClient } from '../llm/llm.client.js';
import { state } from './fixtures.js';

/** The language model is simulated: the tests never call the provider (spec 6.4). */
function interpreter(completion: Completion): InterpreterService {
  const llm = { complete: () => Promise.resolve(completion) } as unknown as LlmClient;
  return new InterpreterService(llm);
}

describe('intent schema', () => {
  it('accepts a valid intent and drops null fields', () => {
    expect(
      parseIntent('{"action":"query","subject":"pods","target":null,"onlyProblems":true}'),
    ).toEqual({ action: 'query', subject: 'pods', onlyProblems: true });
  });

  it('refuses text that is not JSON or does not match the schema', () => {
    expect(parseIntent('Claro! Vou escalar o serviço.')).toBeNull();
    expect(parseIntent('{"action":"delete_namespace","target":"sinaliza"}')).toBeNull();
    expect(parseIntent('{"action":"scale","target":"api-gateway","replicas":"muitas"}')).toBeNull();
    expect(parseIntent('{"action":"set_resources","target":"api-gateway"}')).toBeNull();
  });
});

describe('interpreter', () => {
  it('returns the validated intent', async () => {
    const result = await interpreter({
      ok: true,
      content: '{"action":"scale","target":"occurrence-service","replicas":4}',
    }).interpret('Escala o occurrence-service para 4 réplicas', state());
    expect(result).toEqual({
      kind: 'intent',
      intent: { action: 'scale', target: 'occurrence-service', replicas: 4 },
    });
  });

  it('asks for clarification when the answer does not match the schema', async () => {
    const result = await interpreter({ ok: true, content: '{"acao":"escalar"}' }).interpret(
      'escala',
      state(),
    );
    expect(result).toEqual({ kind: 'invalid' });
  });

  it('reports the provider as unavailable or rate limited', async () => {
    expect(await interpreter({ ok: false, reason: 'unavailable' }).interpret('x', state())).toEqual(
      { kind: 'unavailable', rateLimited: false },
    );
    expect(
      await interpreter({ ok: false, reason: 'rate_limited' }).interpret('x', state()),
    ).toEqual({ kind: 'unavailable', rateLimited: true });
  });

  it('sends the schema and the current state, never secrets', () => {
    const prompt = systemPrompt(state());
    expect(prompt).toContain('"occurrence-service"');
    expect(prompt).toContain('"postgres"');
    expect(prompt).toContain('allow_traffic');
    expect(prompt).not.toMatch(/password|secret|token/i);
  });
});
