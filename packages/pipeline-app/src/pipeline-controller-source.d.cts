import type {ControllerCandidate} from './pipeline-controller-supervisor.cjs';
export function createControllerSourcePreparer(input:{repositoryDirectory:string;stateRoot:string;worktreeHelper?:string}):{prepare(previousSourceCommit?:string):Promise<ControllerCandidate>};
