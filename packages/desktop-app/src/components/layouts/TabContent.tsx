import React from 'react';

interface TabContentProps {
  children: React.ReactNode;
  className?: string;
}

export function TabContent({ children, className = '' }: TabContentProps) {
  return (
    <div className={className}>
      {children}
    </div>
  );
}
