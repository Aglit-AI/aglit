type CanonicalViteLoadEnv=(mode:string,envDir:string|false,prefixes?:string|string[])=>Record<string,string>;
export function loadOperatorViteEnvironment(input:{packageRoot:string;mode:string;loadEnv:CanonicalViteLoadEnv;prefixes?:string|string[];allowEmptyPrefix?:boolean}):Record<string,string>|null;
export function createOperatorViteEnvironmentPlugin(input:{packageRoot:string;mode:string;loadEnv:CanonicalViteLoadEnv}):{name:string;enforce:'pre';configResolved(config:{envPrefix?:string|string[];env:Record<string,unknown>}):void}|null;
