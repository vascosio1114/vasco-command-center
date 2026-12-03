import { MessageSquarePlus } from 'lucide-react';

/** Used by both sidebar header layouts to start a chat through their existing project/session action. */
export function CommandCenterSidebarActions({ onNewChat }: { onNewChat: () => void }) {
  return <button type="button" className="vasco-new-chat" onClick={onNewChat}><MessageSquarePlus size={17} />新對話</button>;
}
