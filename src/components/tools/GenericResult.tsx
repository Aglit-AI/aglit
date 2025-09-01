import React from 'react';
import { ToolStatusMessage } from './ui';

interface GenericResultProps {
  result: {
    success?: boolean;
    message?: string;
  };
  className?: string;
}

export function GenericResult({ result, className = '' }: GenericResultProps) {
  const isSuccess = result?.success !== false;
  const message = result?.message || (isSuccess ? 'Action completed successfully' : 'Action failed');
  
  return (
    <ToolStatusMessage 
      type={isSuccess ? 'success' : 'error'}
      message={message}
      className={className}
    />
  );
}