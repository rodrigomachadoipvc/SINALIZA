import { Inject, Injectable, Logger } from '@nestjs/common';

import { ORCHESTRATOR_CONFIG, type OrchestratorConfig } from '../config.js';

export type Completion =
  | { ok: true; content: string }
  /** `unavailable`: no answer, an error or the usage limit; `invalid`: the model gave no JSON. */
  | { ok: false; reason: 'unavailable' | 'rate_limited' | 'invalid' };

interface ChatResponse {
  choices?: { message?: { content?: string | null } }[];
  error?: { code?: string };
}

/**
 * Chat completions client for any OpenAI-compatible provider (Groq by default). Address, model
 * and key come from the configuration (RNF15); JSON mode makes the provider reject non-JSON.
 */
@Injectable()
export class LlmClient {
  private readonly logger = new Logger(LlmClient.name);

  constructor(@Inject(ORCHESTRATOR_CONFIG) private readonly config: OrchestratorConfig) {}

  async complete(system: string, user: string): Promise<Completion> {
    const { baseUrl, model, apiKey, timeoutMs } = this.config.llm;
    let res: Response;
    try {
      res = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      this.logger.warn(`language model did not answer: ${(error as Error).message}`);
      return { ok: false, reason: 'unavailable' };
    }

    const body = (await res.json().catch(() => ({}))) as ChatResponse;
    if (res.status === 429) return { ok: false, reason: 'rate_limited' };
    // JSON mode: the provider answers 400 json_validate_failed when the model wrote no JSON.
    if (res.status === 400 && body.error?.code === 'json_validate_failed') {
      return { ok: false, reason: 'invalid' };
    }
    if (!res.ok) {
      this.logger.warn(`language model answered ${res.status}`);
      return { ok: false, reason: 'unavailable' };
    }
    const content = body.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.trim() === '')
      return { ok: false, reason: 'invalid' };
    return { ok: true, content };
  }
}
