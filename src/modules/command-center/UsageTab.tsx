import { api } from '@/shared/api';
import type { CommandCenterUsage } from '@/shared/types';
import { useCommandCenterData } from '@/modules/command-center/hooks/useCommandCenterData';

const LABELS: Record<string, string> = { input: '輸入', output: '輸出', cacheCreation: '快取建立', cacheRead: '快取讀取', cachedInput: '快取輸入（包含於輸入）', reasoningOutput: '推理輸出（包含於輸出）', total: '總計' };
const WINDOWS: Record<string, string> = { today: '今日（本地時間）', last7Days: '最近 7 日', last5Hours: '最近 5 小時' };
const format = new Intl.NumberFormat('en-US');

/** Used by CommandCenterStatusPanel to show estimates without implying subscription quotas. */
export function UsageTab({ active }: { active: boolean }) {
  const { data, state } = useCommandCenterData<CommandCenterUsage>(active, api.commandCenter.usage);
  return <div className="vasco-data-tab">
    <p className="vasco-status-note">本機 log 估算；無法讀取 Pro 方案的實際用量上限。Token 統計並非帳單或剩餘配額。</p>
    {state === 'loading' && <p role="status">載入中…</p>}
    {state === 'error' && <p role="status">無法讀取用量</p>}
    {state === 'ready' && data && <>
      {(['claude', 'codex'] as const).map((provider) => <section key={provider}>
        <h3>{provider === 'claude' ? 'Claude' : 'Codex'}</h3>
        {Object.entries(data[provider]).map(([window, counters]) => <section key={window}>
          <h4>{WINDOWS[window]}</h4>
          <dl className="vasco-usage-counters">{Object.entries(counters).map(([key, value]) => <div key={key}>
            <dt>{LABELS[key]} · 本機 log 估算</dt><dd>{format.format(value as number)}</dd>
          </div>)}</dl>
        </section>)}
      </section>)}
      <section><h3>GX10</h3>
        <p className="vasco-status-note">自伺服器啟動起累計（Prometheus metrics）</p>
        {!data.gx10.configured ? <p>未設定</p> : data.gx10.state !== 'available' ? <p>未有數據</p> : <dl className="vasco-usage-counters">
          <div><dt>輸入 · 本機 log 估算（metrics 累計）</dt><dd>{format.format(data.gx10.prompt)}</dd></div>
          <div><dt>輸出 · 本機 log 估算（metrics 累計）</dt><dd>{format.format(data.gx10.generation)}</dd></div>
        </dl>}
      </section>
      <section><h3>Gemini</h3><p>未有數據</p></section>
      <section><h3>Grok</h3><p>未有數據</p></section>
    </>}
  </div>;
}
