import { desktopEnvironment } from './desktop-environment';
import { protectConsoleOutput } from '../shared/runtime/console-output';
import 'reflect-metadata';
import path from 'path';
import fs from 'fs';
import { installRuntimeSupervisorErrorReporting } from './runtime-supervisor-errors';

import { app } from 'electron';

import {
  RuntimeGenerationSupervisor,
  RuntimeSupervisorAlreadyRunningError,
} from '../api/src/services/deploy/runtime-generation-supervisor';
import { startCustomerMacGuestService } from './customer-mac-guest-service.native';
import { startCustomerWindowsGuestService } from './customer-windows-guest-service.native';
import { admittedCustomerDevelopmentSource, startCustomerDevelopmentControl } from './customer-development-control';
import {admittedWindowsDevelopmentSource} from './customer-windows-development-source';
import {startWindowsCustomerDevelopmentControl} from './customer-windows-development-control';
protectConsoleOutput();

let closeFailedDevelopmentStartup:(()=>Promise<void>)|undefined;

const configureUserDataPath = (): void => {
  const userDataPath = process.env.AGLIT_USER_DATA_PATH?.trim();
  if (userDataPath) {
    app.setPath('userData', userDataPath);
  }
};

configureUserDataPath();
if (process.platform === 'darwin' && process.env.AGLIT_LOCAL_GUEST === '1')
  installRuntimeSupervisorErrorReporting(app.getPath('userData'));

app
  .whenReady()
  .then(async () => {
    if (process.platform === 'darwin') {
      app.dock?.hide();
    }

    let supervisor: RuntimeGenerationSupervisor | null = null;
    const windowsSourceAdmission=process.platform==='win32'?admittedWindowsDevelopmentSource():undefined;
    const sourceAdmission = process.platform==='darwin'?admittedCustomerDevelopmentSource():undefined;
    const nativeSourceAdmission=windowsSourceAdmission??sourceAdmission;
    const developmentEntryPath = nativeSourceAdmission
      ? path.join(path.dirname(nativeSourceAdmission.entryPath), 'main.js')
      : !app.isPackaged && process.env.AGLIT_RUNTIME_MODE === 'development' && process.env.NODE_ENV !== 'production'
        ? path.join(__dirname, 'main.js')
        : undefined;
    // The flag selects composition, not authority. Both native factories require
    // the sealed original guest OS owner before acquiring their singleton broker.
    if (process.env.AGLIT_LOCAL_GUEST === '1' && !['darwin', 'win32'].includes(process.platform)) {
      throw new Error('Customer guest supervisor requires a supported native guest');
    }
    const customerGuestServiceFactory = process.env.AGLIT_LOCAL_GUEST === '1'
      ? process.platform === 'darwin' ? startCustomerMacGuestService : startCustomerWindowsGuestService
      : undefined;
    supervisor = new RuntimeGenerationSupervisor({
      customerGuestServiceFactory,
      stableMainPort: Number(process.env.SERVER_PORT || 49117),
      ...(desktopEnvironment ? {
        stableRemotePort: desktopEnvironment.apiPort + 1,
        firstGenerationMainPort: desktopEnvironment.apiPort + 20,
        firstGenerationRemotePort: desktopEnvironment.apiPort + 21,
      } : {}),
      ...(developmentEntryPath
        ? {
            developmentEntryPath,
            appPath: process.execPath,
            stableMainPort: Number(process.env.SERVER_PORT || 55217),
            startTunnel: false,
            firstGenerationMainPort: Number(process.env.SERVER_PORT || 55217) + 20,
            firstGenerationRemotePort: Number(process.env.REMOTE_ACCESS_SERVER_PORT || 55218) + 20,
          }
        : {}),
    });
    let sourceControl: {close():Promise<void>} | undefined;
    const windowsControllerSource=windowsSourceAdmission?.takeInitialGeneration();
    if (developmentEntryPath) {
      let cleanup:Promise<void>|undefined;
      closeFailedDevelopmentStartup=()=>{
        if(cleanup)return cleanup;
        const attempt=cleanup=(async()=>{
        const errors: unknown[] = [];
        for (const close of [
          () => sourceControl?.close(),
          () => supervisor!.close(),
          () => windowsControllerSource?.close(),
        ]) {
          try { await close(); } catch (error) { errors.push(error); }
        }
        if(errors.length)throw errors[0];
        })();
        void attempt.catch(()=>{if(cleanup===attempt)cleanup=undefined});
        return attempt;
      };
      let shuttingDown:Promise<void>|undefined;
      const shutdown = () => shuttingDown??=(async () => {
        try{await closeFailedDevelopmentStartup!();app.exit(0)}
        catch(error){
          // Retain the controller until all original children/native workers
          // have confirmed closure; startup failure follows the same boundary.
          console.error('[RuntimeSupervisor] Original development shutdown remains unconfirmed:',error);
        }
      })().finally(()=>{shuttingDown=undefined});
      process.on('SIGTERM', () => {
        void shutdown();
      });
      process.on('SIGINT', () => {
        void shutdown();
      });
    }
    await supervisor.start();
    if (sourceAdmission) {
      sourceControl = await startCustomerDevelopmentControl(sourceAdmission, entry => supervisor!.replaceDevelopmentGeneration(entry));
    }else if(windowsSourceAdmission){
      sourceControl=await startWindowsCustomerDevelopmentControl(async candidate=>{
        try{candidate.assertCurrent();await supervisor!.replaceDevelopmentGeneration(candidate.entryPath);}
        finally{
          // Each spawned Windows child owns an additional registry lease until
          // its real close and scoped helper cleanup join. Releasing this
          // request lease cannot drop an active or ambiguously failed child.
          await candidate.close();
        }
      });
    }
    if (developmentEntryPath && process.send) {
      let controllerHandoffInFlight = false;
      process.on('message', async (message: unknown) => {
        const request = message as { type?: string; id?: string; entryPath?: string };
        if (
          request?.type === 'replace-development-controller' &&
          typeof request.id === 'string' &&
          typeof request.entryPath === 'string'
        ) {
          if (controllerHandoffInFlight) {
            process.send?.({
              type: 'development-controller-result',
              id: request.id,
              success: false,
              error: 'Controller handoff is already pending',
            });
            return;
          }
          controllerHandoffInFlight = true;
          try {
            const entry = fs.realpathSync(request.entryPath);
            const modulePath = fs.realpathSync(
              path.join(path.dirname(entry), 'runtime-generation-supervisor.js')
            );
            const relative = path.relative(path.resolve(__dirname, '../../..'), modulePath);
            if (
              path.basename(entry) !== 'runtime-supervisor.js' ||
              !relative ||
              relative.startsWith('..') ||
              path.isAbsolute(relative)
            ) {
              throw new Error('Controller module is outside the existing immutable build root');
            }
            const { RuntimeGenerationSupervisor: Controller } = require(modulePath) as {
              RuntimeGenerationSupervisor: typeof RuntimeGenerationSupervisor;
            };
            if (typeof Controller?.prototype?.handoffDevelopmentController !== 'function') {
              throw new Error('Replacement controller does not support preserving handoff');
            }
            supervisor = await supervisor!.handoffDevelopmentController(
              Controller,
              fs.realpathSync(path.join(path.dirname(entry), 'main.js'))
            );
            process.send?.({
              type: 'development-controller-result',
              id: request.id,
              success: true,
            });
          } catch (error) {
            process.send?.({
              type: 'development-controller-result',
              id: request.id,
              success: false,
              error: error instanceof Error ? error.message : String(error),
            });
          } finally {
            controllerHandoffInFlight = false;
          }
          return;
        }
        if (
          request?.type !== 'replace-development-generation' ||
          typeof request.id !== 'string' ||
          typeof request.entryPath !== 'string'
        )
          return;
        try {
          await supervisor!.replaceDevelopmentGeneration(request.entryPath);
          process.send?.({ type: 'development-generation-result', id: request.id, success: true });
        } catch (error) {
          process.send?.({
            type: 'development-generation-result',
            id: request.id,
            success: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      });
      process.send({
        type: 'development-supervisor-ready',
        developmentControllerHandoffVersion: 1,
      });
    }
    app.on('activate', () => {
      void supervisor?.focusActiveGeneration();
    });
  })
  .catch(async (error: unknown) => {
    if (error instanceof RuntimeSupervisorAlreadyRunningError) {
      console.warn(`[DeploySupervisor] ${error.message}; exiting duplicate startup.`);
      app.exit(0);
      return;
    }
    console.error('[DeploySupervisor] Failed to start runtime supervisor:', error);
    if(closeFailedDevelopmentStartup){
      try{await closeFailedDevelopmentStartup()}
      catch(cleanupError){
        console.error('[RuntimeSupervisor] Failed startup cleanup remains unconfirmed; retaining original owner:',cleanupError);
        return;
      }
    }
    app.exit(1);
  });
