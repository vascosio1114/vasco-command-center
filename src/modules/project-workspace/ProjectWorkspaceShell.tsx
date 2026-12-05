import { memo } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { OpsWorkspace } from '@/modules/ops';
import { useProjectSidebarState } from '@/modules/project-workspace/context/ProjectsStateContext';
import { CommandCenterStatusPanel } from '@/modules/command-center';
import ProjectEffects from '@/modules/project-workspace/controllers/ProjectEffects';
import type { ProjectWorkspaceShellProps } from '@/shared/types';
import ProjectCommandPalette from '@/modules/project-workspace/ProjectCommandPalette';
import ProjectMainRegion from '@/modules/project-workspace/ProjectMainRegion';
import ProjectQuickSettingsRegion from '@/modules/project-workspace/ProjectQuickSettingsRegion';
import ProjectSidebarRegion from '@/modules/project-workspace/ProjectSidebarRegion';

/** Rendered by ProjectWorkspaceRoute to lay out the workspace sidebar, main region and global overlays. */
function ProjectWorkspaceShell({
  isMobile,
  ws,
  sendMessage,
  navigate,
}: ProjectWorkspaceShellProps) {
  const location = useLocation();
  const { sidebarSharedProps } = useProjectSidebarState();
  const opsMode = location.pathname.startsWith('/ops');
  if (opsMode) return <div className="vasco-workspace fixed inset-0"><ProjectEffects navigate={navigate}/><OpsWorkspace cloudProjects={sidebarSharedProps.projects} onSession={(session,project)=>{sidebarSharedProps.onProjectSelect(project);sidebarSharedProps.onSessionSelect({...session,__projectId:project.projectId});}} onLoadMore={sidebarSharedProps.onLoadMoreSessions}/></div>;
  return (
    <div
      className="vasco-workspace fixed inset-0 flex flex-col bg-background"
      style={{ bottom: 'var(--keyboard-height, 0px)' }}
    >
      <nav className="ops-mode-bar" aria-label="工作模式"><span aria-current="page">對話</span> ↔ <Link to="/ops">營運</Link></nav>
      <div className="flex min-h-0 flex-1">
      <ProjectEffects navigate={navigate} />
      <ProjectSidebarRegion isMobile={isMobile} />

      <div className="flex min-w-0 flex-1 flex-col">
        <ProjectMainRegion
          isMobile={isMobile}
          ws={ws}
          sendMessage={sendMessage}
          navigate={navigate}
        />
      </div>

      <CommandCenterStatusPanel />
      <ProjectCommandPalette />
      {/* Last flex child on purpose: when pinned it docks to the right of the main region. */}
      <ProjectQuickSettingsRegion />
      </div>
    </div>
  );
}

export default memo(ProjectWorkspaceShell);
