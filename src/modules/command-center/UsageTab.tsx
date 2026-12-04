import { api } from '@/shared/api';
import type { CommandCenterUsage } from '@/shared/types';
import { useCommandCenterData } from '@/modules/command-center/hooks/useCommandCenterData';

const LABELS: Record<string, string> = { input: '輸入', output: '輸出', cacheCreation: '快取建立', cacheRead: '快取讀取', cachedInput: '快取輸入（包含於輸入）', reasoningOutput: '推理輸出（包含於輸出）', total: '總計' };
const WINDOWS: Record<string, string> = { today: '今日（本地時間）', last7Days: '最近 7 日', last5Hours: '最近 5 小時' };
const format = new Intl.NumberFormat('en-US');
const localTime = new Intl.DateTimeFormat('zh-HK', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

/** Used by CommandCenterStatusPanel to show local token estimates and observed plan usage. */
export function UsageTab({ active }: { active: boolean }) {
  const { data, state } = useCommandCenterData<CommandCenterUsage>(active, api.commandCenter.usage);
  return <div className="vasco-data-tab">
    <p className="vasco-status-note">Claude 有資料時使用 status line 用量，Token 統計為本機 log 估算。Codex 方案用量來自最近一次有配額資料的回應。Token 統計並非帳單或剩餘配額。</p>
    {state === 'loading' && <p role="status">載入中…</p>}
    {state === 'error' && <p role="status">無法讀取用量</p>}
    {state === 'ready' && data && <>
      {(['claude', 'codex'] as const).map((provider) => <section key={provider}>
        <h3>{provider === 'claude' ? 'Claude' : 'Codex'}</h3>
        {provider === 'claude' && <ClaudeRateLimits limits={data.claude.rateLimits} />}
        {provider === 'codex' && <>
          {([['fiveHour', '5 小時'], ['weekly', '每週']] as const).map(([key, label]) => {
            const window = data.codex.rateLimits?.[key];
            return <div key={key}>
              <p>{label}：{window ? `${format.format(window.usedPercent)}%` : '未有數據'}</p>
              {window && <p className="vasco-status-note">重置：{localTime.format(new Date(window.resetsAt))}
                {Date.parse(window.resetsAt) <= Date.now() && ' · 已過重置時間，數據可能過時'}
              </p>}
            </div>;
          })}
          {data.codex.rateLimits && <p className="vasco-status-note">資料時間：{localTime.format(new Date(data.codex.rateLimits.observedAt))}（最近一次 Codex 回應）</p>}
        </>}
        {Object.entries(data[provider]).filter(([window]) => window in WINDOWS).map(([window, counters]) => <section key={window}>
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

function ClaudeRateLimits({ limits }: { limits: CommandCenterUsage['claude']['rateLimits'] }) {
  if (!limits || limits.state === 'missing') return <p className="vasco-status-note">未有 status line 資料，以下為本機 log 估算</p>;
  if (limits.state === 'invalid') return <p className="vasco-status-note">status line 資料無法讀取，以下為本機 log 估算</p>;
  if (limits.state === 'stale') return <p className="vasco-status-note">status line 資料已過重置時間（資料時間：{localTime.format(new Date(limits.observedAt))}），以下為本機 log 估算</p>;
  if (limits.state !== 'available') return null;
  return <>
    {([['fiveHour', '5 小時'], ['weekly', '每週']] as const).map(([key, label]) => {
      const window = limits[key];
      return <div key={key}>
        <p>{label}：{window ? `${format.format(window.usedPercent)}%` : '未有數據'}</p>
        {window && <p className="vasco-status-note">重置：{localTime.format(new Date(window.resetsAt))}
          {window.stale && ' · 已過重置時間，數據可能過時（以下為本機估算）'}
        </p>}
      </div>;
    })}
    <p className="vasco-status-note">資料時間：{localTime.format(new Date(limits.observedAt))}（Claude Code status line）</p>
  </>;
}
