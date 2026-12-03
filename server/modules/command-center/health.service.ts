const HEALTH_INTERVAL_MS = 30_000;
const HEALTH_TIMEOUT_MS = 5_000;

type HealthStatus = {
  configured: boolean;
  state: 'online' | 'offline' | 'unknown';
  checkedAt: string | null;
};

type HealthServiceOptions = {
  healthUrl?: string;
  request?: typeof fetch;
  now?: () => number;
};

/** Used by the command-center router to probe one operator-configured health endpoint without credentials. */
export function createHealthService({
  healthUrl = process.env.VASCO_GX10_HEALTH_URL,
  request = fetch,
  now = Date.now,
}: HealthServiceOptions = {}) {
  const configured = Boolean(healthUrl?.trim());
  let target: URL | null = null;
  try {
    const candidate = new URL(healthUrl?.trim() ?? '');
    // Do not allow embedded credentials or token-bearing query strings, nor forward redirects.
    if (['http:', 'https:'].includes(candidate.protocol)
      && !candidate.username && !candidate.password && !candidate.search && !candidate.hash
      && /^\/health\/?$/.test(candidate.pathname)) {
      target = candidate;
    }
  } catch {
    // Invalid configuration is reported without echoing any part of the URL.
  }

  let cached: HealthStatus = { configured, state: 'unknown', checkedAt: null };
  let nextCheckAt = 0;
  let pending: Promise<HealthStatus> | null = null;

  async function probe(): Promise<HealthStatus> {
    try {
      const response = await request(target!, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
      });
      const state = response.ok ? 'online' : 'offline';
      // Never parse or relay the upstream body, headers, URL or error text.
      await response.body?.cancel();
      return { configured, state, checkedAt: new Date(now()).toISOString() };
    } catch {
      return { configured, state: 'offline', checkedAt: new Date(now()).toISOString() };
    }
  }

  return {
    async getHealth(): Promise<HealthStatus> {
      if (!target) return cached;
      if (pending) return pending;
      if (now() < nextCheckAt) return cached;

      // One shared budget per server process, across all users, clients and concurrent requests.
      // Failures consume the same budget. Keep a full cooldown after completion as well.
      nextCheckAt = now() + HEALTH_INTERVAL_MS;
      pending = probe().then((result) => {
        cached = result;
        return result;
      }).finally(() => {
        nextCheckAt = now() + HEALTH_INTERVAL_MS;
        pending = null;
      });
      return pending;
    },
  };
}
