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
