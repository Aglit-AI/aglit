export type CustomerCliBootstrap = Readonly<{
  kind:'aglit-customer-cli-bootstrap-v1';protocol:1;cliVersion:string;
  archiveBytes:number;archiveSha256:string;treeSha256:string;fileCount:number;expandedBytes:number;
}>;
export function parseCustomerCliBootstrap(value:unknown):CustomerCliBootstrap;
export const archiveName:'customer-cli-bootstrap.zip';
export const descriptorName:'customer-cli-bootstrap.json';
