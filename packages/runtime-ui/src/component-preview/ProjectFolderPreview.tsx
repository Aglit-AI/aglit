import { useState } from 'react';
import { useNewChatProjectDirectory } from '../components/chat/new-chat/useNewChatProjectDirectory';
import { NewChatProjectCard } from '../components/chat/new-chat/NewChatProjectCard';

export default function ProjectFolderPreview() {
  const [path, setPath, projects] = useNewChatProjectDirectory('component-preview:root-agent:local');
  const [open, setOpen] = useState(false);
  return <main className="flex min-h-screen items-end justify-center bg-neutral-100 p-4 sm:p-10">
    <div className="w-full max-w-[960px]">
      <NewChatProjectCard employeeId="root-agent" value={path} projects={projects} onSelect={setPath} disabled={false} onOpenChange={setOpen} />
      <textarea aria-label="Chat draft preview" placeholder="Ask anything…" className="min-h-28 w-full resize-none rounded-2xl border border-neutral-200 bg-white p-4 text-neutral-900" autoFocus={!open} />
      <p role="status" className="mt-2 text-xs text-neutral-500">{path ? `New chats start in ${path}` : 'Choose a project folder.'}</p>
    </div>
  </main>;
}
