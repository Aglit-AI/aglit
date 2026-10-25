export function createControllerSelection(file:string):{read():Record<string,unknown>;exists():boolean;write(value:unknown,expected?:Buffer):Promise<void>};
