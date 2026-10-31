import type { Stats } from 'node:fs';
export function assertDirectory(file: string, privateEntry?: boolean): Stats;
export function assertFile(file: string, privateEntry?: boolean): Stats;
export function createPrivateDirectory(file: string): Stats;
export function assertDirectoryAsync(file: string, privateEntry?: boolean): Promise<Stats>;
export function assertFileAsync(file: string, privateEntry?: boolean): Promise<Stats>;
export function createPrivateDirectoryAsync(file: string): Promise<Stats>;
