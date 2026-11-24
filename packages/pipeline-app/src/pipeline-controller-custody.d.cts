export function createControllerParentRetention(input?:{stateRoot?:string}):{directory:string;retain(worker?:{pid:number;entry:string;manifestSha256:string}):Promise<void>;close():Promise<void>};
export function sharedControllerParentRoot():string;
export function profileControllerParentRoot(stateRoot?:string):string;
export function controllerParentRetainsGeneration(pid:number):Promise<boolean>;
