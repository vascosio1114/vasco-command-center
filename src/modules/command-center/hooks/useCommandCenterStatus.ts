import { useEffect, useState } from 'react';

import { api } from '@/shared/api';
import type { CommandCenterHealthStatus } from '@/shared/types';

type LoginState = 'checking' | 'signed-in' | 'signed-out' | 'unknown';

/** Used only by CommandCenterStatusPanel; reads status without invoking provider login or chat. */
export function useCommandCenterStatus(active: boolean) {
  // Holds the last observed service status and timestamp, never inferred quotas or usage.
  const [status, setStatus] = useState<{
    claude: LoginState;
    codex: LoginState;
    gx10: CommandCenterHealthStatus | null;
    checkedAt: string | null;
  }>({ claude: 'checking', codex: 'checking', gx10: null, checkedAt: null });

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let pending = false;

    const readLogin = async (provider: 'claude' | 'codex'): Promise<LoginState> => {
      try {
        if (provider === 'claude') {
          const response = await api.commandCenter.claudeStatus();
          if (!response.ok) return 'unknown';
          const payload = await response.json();
          return ['signed-in', 'signed-out', 'unknown'].includes(payload.state) ? payload.state : 'unknown';
        }
        const response = await api.providers.authStatus(provider);
        if (!response.ok) return 'unknown';
        const payload = await response.json();
        if (payload.success !== true || payload.data?.error
          || typeof payload.data?.authenticated !== 'boolean') return 'unknown';
        return payload.data.authenticated ? 'signed-in' : 'signed-out';
      } catch {
        return 'unknown';
      }
    };

    const refresh = async () => {
      if (disposed || pending || document.hidden) return;
      pending = true;
      const readHealth = async (): Promise<CommandCenterHealthStatus | null> => {
        try {
          const response = await api.commandCenter.gx10Health();
          if (!response.ok) return null;
          const payload = await response.json();
          if (typeof payload.configured !== 'boolean'
            || !['online', 'offline', 'unknown'].includes(payload.state)) return null;
          return payload;
        } catch {
          return null;
        }
      };
      const [claude, codex, gx10] = await Promise.all([
        readLogin('claude'), readLogin('codex'), readHealth(),
      ]);
      if (!disposed) setStatus({ claude, codex, gx10, checkedAt: new Date().toISOString() });
      pending = false;
    };

    void refresh();
    const interval = window.setInterval(() => void refresh(), 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active]);

  return status;
}
