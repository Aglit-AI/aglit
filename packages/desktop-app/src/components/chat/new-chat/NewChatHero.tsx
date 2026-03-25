import React from 'react';

interface NewChatHeroProps {
  agentDisplayName: string;
  agentDescription: string;
}

export const NewChatHero = React.memo(function NewChatHero({
  agentDisplayName,
  agentDescription,
}: NewChatHeroProps) {
  return (
    <div className="mb-5">
      <div className="min-w-0">
        <h1 className="text-[30px] font-semibold tracking-[-0.04em] text-slate-900 dark:text-white">
          {`Chat with ${agentDisplayName}`}
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-slate-500 dark:text-slate-400">
          {agentDescription}
        </p>
      </div>
    </div>
  );
});
