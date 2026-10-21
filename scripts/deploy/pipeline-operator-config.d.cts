export function operatorConfigurationRoots(input:{sourceRoot:string;packagePath:string;env?:Record<string,string|undefined>}):Readonly<{operatorRoot:string;operatorPackageRoot:string;bound:boolean}>;
export function readOperatorFile(file:string,options?:{bound?:boolean;maximumBytes?:number;optional?:boolean}):Buffer|null;
