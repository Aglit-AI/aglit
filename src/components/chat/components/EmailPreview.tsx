import React from 'react';
import { Mail, User, Users, FileText } from 'lucide-react';

interface EmailPreviewProps {
  arguments: Record<string, any>;
}

export function EmailPreview({ arguments: args }: EmailPreviewProps) {
  return (
    <div>
      
      {args.to && (
        <div className="w-full flex items-center space-x-2">
          <User className="w-3 h-3  flex-shrink-0" />
          <span className="text-xs font-medium">To: </span>
          <span className="text-xs  ">{args.to}</span>
        </div>
      )}
      
      {args.cc && (
        <div className="w-full flex items-center space-x-2">
          <Users className="w-3 h-3  flex-shrink-0" />
          <span className="text-xs font-medium text-blue-700 ">CC: </span>
          <span className="text-xs">{args.cc}</span>
        </div>
      )}
      
      {args.subject && (
        <div className="w-full flex items-center space-x-2">
          <FileText className="w-3 h-3  flex-shrink-0" />
          <span className="text-xs font-medium">Subject: </span>
          <span className="text-xs  font-medium">{args.subject}</span>
        </div>
      )}
      
      {args.body && (
        <div className="w-full">
          <div className="flex items-center space-x-2 mb-2">
            <Mail className="w-3 h-3 flex-shrink-0" />
            <span className="text-xs font-medium">Message: </span>
          </div>
          <div className="w-full text-xs bg-white border py-3 px-3 rounded-lg mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap shadow-sm">
              {typeof args.body === 'string' ? args.body.replace(/\\n/g, '\n') : args.body}
          </div>
        </div>
      )}
    </div>
  );
}