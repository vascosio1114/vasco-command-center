import { api } from '@/shared/api';
import type { CommandCenterSchedules } from '@/shared/types';
import { useCommandCenterData } from '@/modules/command-center/hooks/useCommandCenterData';

const STATUS_LABELS: Record<string, string> = { ok: '正常', warning: '注意', error: '錯誤', running: '運行中', unknown: '未知', 'no-report': '未有報告' };

/** Used by CommandCenterStatusPanel for read-only schedule and review metadata. */
export function SchedulesTab({ active }: { active: boolean }) {
  const { data, state } = useCommandCenterData<CommandCenterSchedules>(active, api.commandCenter.schedules);
  return <div className="vasco-data-tab">
    <p className="vasco-status-note">唯讀 · 上次運行以最新報告的修改時間為準。</p>
    {state === 'loading' && <p role="status">載入中…</p>}
    {state === 'error' && <p role="status">無法讀取定期任務</p>}
    {state === 'ready' && data && (!data.configured ? <p>未設定定期任務</p> : data.tasks.length === 0 ? <p>未有定期任務</p> :
      <ul className="vasco-schedule-list">{data.tasks.map((task, index) => <li key={`${task.agent}-${index}`}>
        <dl>{[
          ['任務', task.task], ['agent', task.agent], ['頻率', task.frequency], ['審核者', task.reviewer],
          ['上次運行', task.lastRunAt ? new Date(task.lastRunAt).toLocaleString() : '未有記錄'],
          ['狀態', STATUS_LABELS[task.status] ?? '未知'], ['等審核', task.pendingReview ? '是' : '否'],
        ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </li>)}</ul>)}
  </div>;
}
