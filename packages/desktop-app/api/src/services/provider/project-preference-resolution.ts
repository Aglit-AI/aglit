import type { RuntimeApi } from '@aglit-ai/types';
export type Choice = {teamId:string;deviceId:string;employeeId:string;path:string;groupId?:string};
export function resolveProjectChoices(choices: Choice[], deviceId: string, employeeId: string, folders: RuntimeApi.FolderSyncFolderView[]) {
  const paths = choices.map(choice => {
    const local = choice.groupId ? folders.find(folder => folder.account_group_id === choice.groupId)?.local_path : undefined;
    if (local) return local;
    return choice.deviceId === deviceId && choice.employeeId === employeeId ? choice.path : null;
  });
  const projects = [...new Set([...paths.filter((path):path is string => !!path), ...folders.filter(folder => folder.account_group_id && folder.enabled).map(folder => folder.local_path)])];
  return {selected:paths.find(path => !!path) ?? projects[0] ?? null,selection_unavailable:choices.length > 0 && !paths[0] && !projects.length,projects};
}

/** Caller identity comes from the authenticated execution context, never tool arguments. */
export function projectPreferencePrincipal(owner: {ownerId:string;token:string;email?:string}, context?: {userId?:string;publicApiAccessToken?:string;isRemoteSession?:boolean;metadata?:Record<string,any>}) {
  const callerEmail = context?.metadata?.remoteAuth?.userEmail;
  // remoteAuth is overwritten from the verified request boundary, never tool input.
  // Signed Console sessions carry the verified email rather than a bearer token.
  const sameOwner = typeof callerEmail === 'string' && typeof owner.email === 'string' &&
    callerEmail.trim().toLowerCase() === owner.email.trim().toLowerCase() && !!owner.email.trim() &&
    (!context?.userId || context?.userId === owner.ownerId);
  if ((context?.isRemoteSession || callerEmail !== undefined) && !sameOwner && (!context?.userId || !context?.publicApiAccessToken) || context?.publicApiAccessToken && !context?.userId || context?.userId && context?.userId !== owner.ownerId && !context?.publicApiAccessToken)
    throw Error('Authenticated project preference caller required');
  return {ownerId:context?.userId ?? owner.ownerId,token:context?.publicApiAccessToken ?? owner.token};
}
