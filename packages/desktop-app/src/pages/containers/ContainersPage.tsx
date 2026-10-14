import { VmExecutionInfo } from '../../components/terminal/VmExecutionInfo';

/** Compatibility route for links saved before terminal profiles were retired. */
export function ContainersPage() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 p-6">
      <h1 className="text-xl font-semibold text-white">Terminal and files</h1>
      <VmExecutionInfo />
      <p className="text-sm text-slate-400">Open a chat to run commands, inspect files or view a live terminal.</p>
    </div>
  );
}
