import { container } from 'tsyringe';
import { DesktopService } from '../services/core/desktop-automation-service';

/**
 * Open a native terminal window through the DesktopService abstraction.
 */
export async function openNativeTerminalWindow(
  workingDirectory: string | undefined,
  initialCommand?: string
): Promise<void> {
  const desktopService = container.resolve(DesktopService);
  await desktopService.openTerminalWindow({ workingDirectory, initialCommand });
}
