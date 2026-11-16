import { CircleAlert } from 'lucide-react';

export function EmployeeConnectionWarning({ message, className = '' }: { message: string; className?: string }) {
  return <span title={message} role="img" aria-label={message}
    className={`inline-flex shrink-0 items-center justify-center text-red-600 ${className}`}>
    <CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />
  </span>;
}
