// Keep origin validation usable without loading the sign-in client or route catalog.
export function accountServerOrigin(input:string,allowLoopback=false){
 const value=input.trim();const url=new URL(value.includes('://')?value:'https://'+value);
 if(url.username||url.password||url.search||url.hash||url.pathname!=='/'||url.protocol!=='https:'&&!(allowLoopback&&url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw Error('Enter an HTTPS server address without a path, query, or credentials.');
 return url.origin;
}
