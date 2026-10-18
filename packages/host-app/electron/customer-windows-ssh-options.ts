/** OpenSSH parses -o values again after native argv parsing. Quote one literal
 * known-hosts filename; Windows separators and percent tokens must stay literal. */
export function managedWindowsKnownHostsOption(file:string):string {
 if(typeof file!=='string'||file.length<4||file.length>4096||! /^[A-Za-z]:\\/.test(file)||/[\x00-\x1f\x7f"<>|?*]/.test(file)||file.includes('${'))throw new Error('Literal native known-hosts file required');
 return 'UserKnownHostsFile="'+file.replace(/\\/g,'/').replace(/%/g,'%%')+'"';
}
