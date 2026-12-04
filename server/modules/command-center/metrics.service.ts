import { validateGx10HealthUrl } from '@/shared/index.js';

/** Used by usage service and tests for a credential-free, process-wide metrics snapshot. */
export function createMetricsService({ healthUrl = process.env.VASCO_GX10_HEALTH_URL, request = fetch, now = Date.now }: {
  healthUrl?: string; request?: typeof fetch; now?: () => number;
} = {}) {
  const target = validateGx10HealthUrl(healthUrl);
  if (target) target.pathname = '/metrics';
  const configured = Boolean(healthUrl?.trim());
  let cached = { configured, state: 'unknown' as 'unknown' | 'available' | 'unavailable', prompt: 0, generation: 0 };
  let pending: Promise<typeof cached> | null = null;
  let expires = 0;

  async function probe() {
    try {
      const response = await request(target!, {
        method: 'GET', headers: { Accept: 'text/plain' }, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) { await response.body?.cancel(); throw new Error('unavailable'); }
      // Bound upstream data, including unusual or malformed responses.
      const reader = response.body?.getReader();
      if (!reader) throw new Error('unavailable');
      let text = '';
      let bytes = 0;
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          bytes += value.length;
          if (bytes > 2 * 1024 * 1024) throw new Error('too-large');
          text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
      } finally { await reader.cancel(); }
      let prompt = 0;
      let generation = 0;
      const found = new Set<string>();
      for (const line of text.split(/\r?\n/)) {
        const match = line.match(/^vllm:(prompt|generation)_tokens_total(?:\{.*\})?\s+([+\-\d.eE]+)(?:\s+\d+)?\s*$/);
        if (!match) continue;
        const value = Number(match[2]);
        if (!Number.isFinite(value) || value < 0) continue;
        found.add(match[1]);
        if (match[1] === 'prompt') prompt += value;
        else generation += value;
      }
      if (found.size !== 2) throw new Error('missing-counters');
      return { configured, state: 'available' as const, prompt, generation };
    } catch {
      return { configured, state: 'unavailable' as const, prompt: 0, generation: 0 };
    }
  }

  return {
    async getMetrics() {
      if (!target) return cached;
      if (pending) return pending;
      if (now() < expires) return cached;
      pending = probe().then((result) => { cached = result; return result; }).finally(() => {
        expires = now() + 30_000;
        pending = null;
      });
      return pending;
    },
  };
}
