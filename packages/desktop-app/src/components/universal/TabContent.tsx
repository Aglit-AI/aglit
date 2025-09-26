import React from 'react';

interface TabContentProps {
  children: React.ReactNode;
  className?: string;
}

export function TabContent({ children, className = '' }: TabContentProps) {
  return (
    <div className={`bg-gray-100 dark:bg-neutral-800 ${className}`}>
      {children}
    </div>
  );
}