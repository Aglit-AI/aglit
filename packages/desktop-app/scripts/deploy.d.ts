// packages/desktop-app/scripts/deploy.d.ts
// Minimal declaration file for deploy.js to provide type information for tests.

export declare function calculateSha512(filePath: string): Promise<string>;
export declare function correctReleaseArtifactHashes(version: string): Promise<void>;
export declare function main(): Promise<void>;
export declare function bumpVersion(type?: 'patch' | 'minor' | 'major'): string;
export declare function buildApp(): void;
export declare function packageInstallers(options?: { noSign?: boolean }): void;
export declare function createGitHubRelease(version: string): void;
