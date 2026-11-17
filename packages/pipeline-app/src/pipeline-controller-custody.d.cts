export function createControllerParentRetention():{retain(worker?:{pid:number;entry:string;manifestSha256:string}):Promise<void>;close():Promise<void>};
export function controllerParentRetainsGeneration(pid:number):Promise<boolean>;
