/**
 * Compatibility wrapper for the desktop automation service.
 *
 * Many modules still import `./desktop-service`, so we re-export the renamed
 * implementation to avoid breaking incremental builds while the codebase
 * transitions to the new file structure.
 */
export * from './desktop-automation-service';
