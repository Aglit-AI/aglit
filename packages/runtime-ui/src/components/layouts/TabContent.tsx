import React, { memo } from 'react';

interface TabContentProps {
  children: React.ReactNode;
  className?: string;
}

export const TabContent = memo(function TabContent({ children, className = '' }: TabContentProps) {
  return <div className={className}>{children}</div>;
});
