/** Main-only native relay lease. No renderer may construct this authority. */
export type CustomerHostProductConnection={url:string;token:string;detach?:()=>Promise<void>;isLive?:()=>boolean;onInvalidated?:(listener:()=>void)=>()=>void};
