import { ChevronRight, Folder } from 'lucide-react';

/** Used by sidebar project rows to distinguish expandable projects from nested chats. */
export function CommandCenterProjectIcon({ expanded }: { expanded: boolean }) {
  return <span className="vasco-project-icon" aria-hidden="true"><ChevronRight size={12} style={{ transform: expanded ? 'rotate(90deg)' : undefined }} /><Folder size={16} /></span>;
}
