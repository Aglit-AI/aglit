import { memo } from 'react';
import { ChevronDown } from 'lucide-react';
import { SidebarNavButton, SidebarIcon } from './SidebarNavButton';

interface SidebarCollapsibleItem {
  key: string;
  label: string;
  icon: SidebarIcon;
  onClick: () => void;
  active?: boolean;
  title?: string;
}

interface SidebarCollapsibleSectionProps {
  collapsed: boolean;
  label: string;
  icon: SidebarIcon;
  expanded: boolean;
  onToggle: () => void;
  title?: string;
  items: SidebarCollapsibleItem[];
}

export const SidebarCollapsibleSection = memo(function SidebarCollapsibleSection({
  collapsed,
  label,
  icon,
  expanded,
  onToggle,
  title,
  items,
}: SidebarCollapsibleSectionProps) {
  return (
    <div>
      <SidebarNavButton
        collapsed={collapsed}
        icon={icon}
        label={label}
        title={title}
        onClick={onToggle}
        className="hover:-translate-y-[1px]"
        trailing={
          !collapsed ? (
            <ChevronDown
              size={14}
              className={`transition-transform duration-300 ${expanded ? 'rotate-180' : ''}`}
            />
          ) : undefined
        }
      />
      <div
        className={`grid transition-all duration-300 ease-out ${
          collapsed
            ? 'grid-rows-[0fr] opacity-0'
            : expanded
              ? 'grid-rows-[1fr] opacity-100'
              : 'grid-rows-[0fr] opacity-0'
        } ${collapsed ? '' : 'mt-1'}`}
      >
        <div className="overflow-hidden space-y-1">
          {items.map(item => (
            <SidebarNavButton
              key={item.key}
              collapsed={collapsed}
              icon={item.icon}
              label={item.label}
              title={item.title}
              nested
              active={item.active}
              onClick={item.onClick}
              className="hover:-translate-y-[1px]"
            />
          ))}
        </div>
      </div>
    </div>
  );
});
