import { useEffect, useRef, useState } from 'react';
import { PanelRightOpen, X } from 'lucide-react';

import { useCommandCenterStatus } from '@/modules/command-center/hooks/useCommandCenterStatus';

const WIDE_LAYOUT_QUERY = '(min-width: 1200px)';
const LOGIN_LABELS = {
  checking: '檢查中',
  'signed-in': '已登入',
  'signed-out': '未登入',
  unknown: '無法確認',
};

/** Used by project-workspace to show real provider login and optional GX10 health in a collapsible panel. */
export function CommandCenterStatusPanel() {
  // Dock the panel on wide workspaces, and use a native modal drawer on smaller screens.
  const [wide, setWide] = useState(() => window.matchMedia(WIDE_LAYOUT_QUERY).matches);
  // The user controls panel visibility; phones start closed to keep the chat readable.
  const [open, setOpen] = useState(() => window.matchMedia(WIDE_LAYOUT_QUERY).matches);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  // Restore keyboard focus only after the closed layout has committed and the toggle is visible.
  const restoreToggleFocus = useRef(false);
  const status = useCommandCenterStatus(open);

  useEffect(() => {
    const query = window.matchMedia(WIDE_LAYOUT_QUERY);
    const change = () => {
      setWide(query.matches);
      if (!query.matches) setOpen(false);
    };
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!wide && open && !dialog.open) dialog.showModal();
    else if (dialog.open) dialog.close();
  }, [open, wide]);

  useEffect(() => {
    if (!open && restoreToggleFocus.current) {
      // The drawer's native close also restores focus; wait until it has finished
      // and CSS has revealed the toggle before applying our explicit return target.
      const frame = window.requestAnimationFrame(() => {
        toggleRef.current?.focus();
        restoreToggleFocus.current = false;
      });
      return () => window.cancelAnimationFrame(frame);
    }
  }, [open]);

  const close = () => {
    restoreToggleFocus.current = true;
    setOpen(false);
  };
  const contents = (
    <>
      <header className="vasco-status-heading">
        <div><p className="vasco-eyebrow">WORKSPACE STATUS</p><h2 id="vasco-status-title">服務狀態</h2></div>
        <button type="button" onClick={close} aria-label="收起服務狀態" className="vasco-icon-button"><X size={16} /></button>
      </header>
      <p className="vasco-status-note">只顯示實際檢查結果</p>
      <dl className="vasco-service-list" aria-live="polite">
        {(['claude', 'codex'] as const).map((provider) => (
          <div className="vasco-service" key={provider}>
            <dt><span className="vasco-service-mark" aria-hidden="true">{provider === 'claude' ? '∗' : '>_'}</span>{provider === 'claude' ? 'Claude' : 'Codex'}</dt>
            <dd data-state={status[provider]}><span className="vasco-status-dot" />{LOGIN_LABELS[status[provider]]}</dd>
          </div>
        ))}
        {status.gx10?.configured && (
          <div className="vasco-service">
            <dt><span className="vasco-service-mark" aria-hidden="true">gx</span>GX10</dt>
            <dd data-state={status.gx10.state}><span className="vasco-status-dot" />{status.gx10.state === 'online' ? '在線' : status.gx10.state === 'offline' ? '離線' : '無法確認'}</dd>
            {status.gx10.checkedAt && <p className="vasco-status-note">Health 檢查 · {new Date(status.gx10.checkedAt).toLocaleTimeString()}</p>}
          </div>
        )}
      </dl>
      <p className="vasco-status-note">Claude 由原生 CLI 唯讀檢查；Codex 由 provider API 回報。登入狀態並不代表模型請求一定成功。</p>
      {status.checkedAt && <p className="vasco-status-note">最後更新 · <time dateTime={status.checkedAt}>{new Date(status.checkedAt).toLocaleTimeString()}</time></p>}
    </>
  );

  return (
    <>
      <button ref={toggleRef} type="button" className="vasco-status-toggle" aria-expanded={open} aria-controls="vasco-status-panel" aria-label="服務狀態" onClick={() => setOpen(!open)}><PanelRightOpen size={17} /></button>
      {wide && open && <aside id="vasco-status-panel" className="vasco-status-panel" aria-labelledby="vasco-status-title">{contents}</aside>}
      {!wide && <dialog ref={dialogRef} id="vasco-status-panel" className="vasco-status-panel vasco-status-drawer" aria-labelledby="vasco-status-title" onCancel={close} onClose={() => setOpen(false)}>{contents}</dialog>}
    </>
  );
}
