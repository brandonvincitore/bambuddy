import type { ReactNode } from 'react';
import { useOutletContext } from 'react-router-dom';
import { ChevronDown, type LucideIcon } from 'lucide-react';
import type { WorkspaceMode } from './WorkspaceNavigation';
import { Card, CardHeader } from '../Card';
import './settings.css';

// Keep the actual fields mounted. Collapsing a group cannot discard a draft,
// interrupt an autosave, or change which settings the user can edit.
export function SettingsGroup({ id, title, hint, icon: Icon, children, showFleetIcon }: {
  id: string;
  title: string;
  hint: string;
  icon: LucideIcon;
  children: ReactNode;
  showFleetIcon?: boolean;
}) {
  const workspace = useOutletContext<WorkspaceMode | null>();
  if (!workspace?.active) return <Card id={id}>
    <CardHeader>
      <h2 className="text-lg font-semibold text-white flex items-center gap-2">
        {showFleetIcon && <Icon className="w-5 h-5" />}{title}
      </h2>
    </CardHeader>
    {children}
  </Card>;

  return <details className="ws-settings-group" id={id}>
    <summary>
      <Icon aria-hidden />
      <span><strong>{title}</strong><small>{hint}</small></span>
      <ChevronDown aria-hidden />
    </summary>
    {children}
  </details>;
}
