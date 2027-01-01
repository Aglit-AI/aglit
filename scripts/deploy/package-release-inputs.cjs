'use strict';
// Frozen source scopes for the normal native package producers. This module
// only classifies source; it cannot admit an artifact or perform publication.
// Authored Windows compiler/resources and native build/inspection/publication
// inputs. Keep their defining modules and conditional signer/schema imports.
// Mac-only command reconciliation is not part of these Windows entrypoints.
const WINDOWS_DEPLOY_INPUTS=Object.freeze([
 'scripts/deploy/prepare-mini-computer-cli.cjs',
 'scripts/deploy/package-output-pipeline-inputs.cjs',
 'scripts/deploy/customer-cli-bootstrap-vendors.json',
 'scripts/deploy/desktop-release-environment.schema.json',
 'scripts/deploy/verify-cli-bootstrap-vendor.py',
 'scripts/deploy/npm-package-release.cjs',
 'scripts/deploy/cli-device-acceptance.cjs',
 'scripts/deploy/cli-device-acceptance-report.cjs',
 'scripts/deploy/scan-npm-release.py',
 'scripts/deploy/README-package-publication-windows-retirement.md',
 'scripts/deploy/README-windows-build-output-custody.md',
 'scripts/deploy/action-tools-artifact-cache.cjs',
 'scripts/deploy/android-pipeline-intermediates.cjs',
 'scripts/deploy/asar-closed-inventory.py',
 'scripts/deploy/bootstrap-host-mac-pnpm.cjs',
 'scripts/deploy/build-github-package.cjs',
 'scripts/deploy/build-desktop-windows-vm.cjs',
 'scripts/deploy/build-stage.cjs',
 'scripts/deploy/clone-package-publication-asset.py',
 'scripts/deploy/cloudflare-deploy-auth.cjs',
 'scripts/deploy/current-customer-host-preservation.ps1',
 'scripts/deploy/customer-controller-entry-v2.schema.json',
 'scripts/deploy/customer-controller-entry.schema.json',
 'scripts/deploy/customer-controller-package.cjs',
 'scripts/deploy/customer-controller-package.schema.json',
 'scripts/deploy/customer-controller-restore.schema.json',
 'scripts/deploy/customer-controller-windows-custody.cjs',
 'scripts/deploy/customer-controller-windows-custody.schema.json',
 'scripts/deploy/customer-controller-windows-package.cjs',
 'scripts/deploy/customer-guest-archive.schema.json',
 'scripts/deploy/customer-host-entry.schema.json',
 'scripts/deploy/customer-installer-manifest.schema.json',
 'scripts/deploy/customer-installer-windows-manifest.schema.json',
 'scripts/deploy/customer-mac-bundled-guest.cjs',
 'scripts/deploy/customer-mac-factory-bundle.cjs',
 'scripts/deploy/customer-mac-factory-bundle.schema.json',
 'scripts/deploy/customer-mac-native-guest.cjs',
 'scripts/deploy/customer-mac-native-guest.schema.json',
 'scripts/deploy/customer-mac-vendor-bootstrap.cjs',
 'scripts/deploy/customer-native-output-admission.cjs',
 'scripts/deploy/customer-windows-desktop-resources.cjs',
 'scripts/deploy/customer-windows-guest-archive.schema.json',
 'scripts/deploy/customer-windows-guest-baseline.schema.json',
 'scripts/deploy/customer-windows-signature.cjs',
 'scripts/deploy/customer-windows-codex-resource.cjs',
 'scripts/deploy/deploy-startup-cleanup.cjs',
 'scripts/deploy/github-package-contract.cjs',
 'scripts/deploy/github-package-release.cjs',
 'scripts/deploy/github-package-release.schema.json',
 'scripts/deploy/heavy-deploy-lease-disk-admission.cjs',
 'scripts/deploy/host-release-privacy.cjs',
 'scripts/deploy/release-privacy-policy.cjs',
 'scripts/deploy/github-release-publisher.cjs',
 'scripts/deploy/github-release-publisher.schema.json',
 'scripts/deploy/inspect-shared-release-zip.py',
 'scripts/deploy/install-shared-host-controller.ps1',
 'scripts/deploy/macos-signing-keychain.cjs',
 'scripts/deploy/macos-signing-context.py',
 'scripts/deploy/macos-signing-native.py',
 'scripts/deploy/macos-signing-native.cjs',
 'scripts/deploy/macos-signing-shim.cjs',
 'packages/desktop-app/scripts/utils/macos-signing-hook.cjs',
 'scripts/dev/deployer-file-secrets.cjs',
 'scripts/dev/deployer-secret-bundle.cjs',
 'scripts/deploy/release-credentials.cjs',
 'scripts/deploy/managed-chrome-extension-version.cjs',
 'scripts/deploy/managed-controller-entry.schema.json',
 'scripts/deploy/managed-deployer-disk-budget.mjs',
 'scripts/deploy/managed-host-installer-manifest.schema.json',
 'scripts/deploy/managed-host-windows-installer-manifest.schema.json',
 'scripts/deploy/windows-app-branding.cjs',
 'scripts/deploy/windows-build-output-custody.cjs',
 'scripts/deploy/windows-build-output-custody.ps1',
 'scripts/deploy/windows-build-output-custody.schema.json',
 'scripts/deploy/windows-build-native-job.cjs',
 'scripts/deploy/windows-build-native-job.ps1',
 'scripts/deploy/windows-native-chrome-extension-settings.ps1',
 'scripts/deploy/windows-native-pipe.cjs',
 'scripts/deploy/managed-macos-tcc.py',
 'scripts/deploy/managed-macos-customer-vendor-policy.py',
 'scripts/deploy/managed-macos-customer-cli-permissions.py',
 'scripts/deploy/managed-windows-full-bundle.cjs',
 'scripts/deploy/native-package-manager.cjs',
 'scripts/deploy/native-pnpm-store.cjs',
 'scripts/deploy/native-pnpm-store.py',
 'scripts/deploy/npm-desktop-runtime-release.cjs',
 'scripts/deploy/package-evidence-path.cjs',
 'scripts/deploy/pipeline-release-snapshot-binding.cjs',
 'scripts/deploy/pipeline-release-snapshot.cjs',
 'scripts/deploy/npm-desktop-runtime.schema.json',
 'scripts/deploy/npm-publishing-client.cjs',
 'scripts/deploy/npm-runtime-contract.cjs',
 'scripts/deploy/npm-runtime-readiness.cjs',
 'scripts/deploy/npm-runtime-plan.schema.json',
 'scripts/deploy/scan-npm-runtime.py',
 'scripts/deploy/package-dependency-heavy-lease.py',
 'scripts/deploy/package-output-native-custody.py',
 'scripts/deploy/native_elicitation_contract.py',
 'scripts/deploy/package-build-dependencies.cjs',
 'scripts/deploy/package-build-receipt.cjs',
 'scripts/deploy/package-cd-windows-native-input-contract.cjs',
 'scripts/deploy/package-cd-windows-native-input.cjs',
 'scripts/deploy/store-controller-toolchain.cjs',
 'scripts/deploy/controller-output-layout.cjs',
 'scripts/deploy/package-cd-windows-native-input.schema.json',
 'scripts/deploy/package-customer-mac.cjs',
 'scripts/deploy/package-native-build-receipt.schema.json',
 'scripts/deploy/package-native-publication.schema.json',
 'scripts/deploy/package-output-allocation.cjs',
 'scripts/deploy/package-expanded-stage.cjs',
 'scripts/deploy/package-output-slots.cjs',
 'scripts/deploy/package-output-slots.schema.json',
 'scripts/deploy/package-output-build-capacity.cjs',
 'scripts/deploy/package-output-lifecycle.cjs',
 'scripts/deploy/package-output-reader-policy.cjs',
 'scripts/deploy/package-output-references.cjs',
 'scripts/deploy/package-output-retention.cjs',
 'scripts/deploy/package-output-use.cjs',
 'scripts/deploy/package-publication-mac-auth.schema.json',
 'scripts/deploy/package-publication-owner.cjs',
 'scripts/deploy/package-publication-owner.schema.json',
 'scripts/deploy/package-publication-stage.cjs',
 'scripts/deploy/package-publication-windows-owner.ps1',
 'scripts/deploy/package-publication-windows-recovery.cjs',
 'scripts/deploy/package-publication-windows-recovery.ps1',
 'scripts/deploy/package-publication-windows-recovery.schema.json',
 'scripts/deploy/package-publication-windows-recovery-custody.ps1',
 'scripts/deploy/package-publication-windows-recovery-custody.schema.json',
 'scripts/deploy/package-publication-windows-retirement.cjs',
 'scripts/deploy/package-publication-windows-retirement.ps1',
 'scripts/deploy/package-publication-windows-retirement.schema.json',
 'scripts/deploy/package-publication.cjs',
 'scripts/deploy/package-publication.schema.json',
 'scripts/deploy/package-receipt-files.cjs',
 'scripts/deploy/package-release-inputs.cjs',
 'scripts/deploy/package-release-version.cjs',
 'scripts/deploy/package-source-policy.cjs',
 'scripts/deploy/package-source-admission.schema.json',
 'scripts/deploy/package-mac-publication-source-policy.schema.json',
 'scripts/deploy/package-windows-publication-source-policy.schema.json',
 'scripts/deploy/retire-closed-package-publication.cjs',
 'scripts/deploy/retire-closed-windows-package-publication.cjs',
 'scripts/deploy/retire-closed-windows-package-publication.ps1',
 'scripts/deploy/retire-closed-windows-package-publication.schema.json',
 'scripts/deploy/package-windows-local-host-verification.schema.json',
 'scripts/deploy/package-windows-password-host-verification.schema.json',
 'scripts/deploy/package-windows-publication-acceptance.cjs',
 'scripts/deploy/package-windows-publication-acceptance.schema.json',
 'scripts/deploy/package-windows-publication-policy.schema.json',
 'scripts/deploy/pipeline-android-preparation-proof.cjs',
 'scripts/deploy/pipeline-android-source-admission.schema.json',
 'scripts/deploy/pipeline-android-source-reuse.cjs',
 'scripts/deploy/pipeline-archive-candidate.cjs',
 'scripts/deploy/pipeline-artifacts.cjs',
 'scripts/deploy/pipeline-build-cache.cjs',
 'scripts/deploy/pipeline-build-lane.cjs',
 'scripts/deploy/pipeline-build-workspace.cjs',
 'scripts/deploy/pipeline-disk-budget.cjs',
 'scripts/deploy/pipeline-generated-route-proof.cjs',
 'scripts/deploy/pipeline-git-environment.cjs',
 'scripts/deploy/pipeline-git-refresh.cjs',
 'scripts/deploy/pipeline-host-artifact-import.cjs',
 'scripts/deploy/pipeline-host-artifact-source.schema.json',
 'scripts/deploy/pipeline-host-cache.cjs',
 'scripts/deploy/pipeline-host-cache.schema.json',
 'scripts/deploy/pipeline-host-capacity-sdk.cjs',
 'scripts/deploy/pipeline-host-controller-transport.cjs',
 'scripts/deploy/pipeline-host-controller-update.cjs',
 'scripts/deploy/pipeline-host-controller-update.schema.json',
 'scripts/deploy/pipeline-host-dependencies.cjs',
 'scripts/deploy/pipeline-host-projection-lifecycle.cjs',
 'scripts/deploy/pipeline-host-projection-lifecycle.schema.json',
 'scripts/deploy/pipeline-host-projection-native.cjs',
 'scripts/deploy/pipeline-host-projection-native.ps1',
 'scripts/deploy/pipeline-host-producer-admission.cjs',
 'scripts/deploy/pipeline-host-producer-admission.schema.json',
 'scripts/deploy/pipeline-host-producer-recipe.schema.json',
 'scripts/deploy/pipeline-host-producer.cjs',
 'scripts/deploy/pipeline-host-producer.schema.json',
 'scripts/deploy/pipeline-host-recipe-policy-index.schema.json',
 'scripts/deploy/pipeline-host-retention.cjs',
 'scripts/deploy/pipeline-lane-layout.cjs',
 'scripts/deploy/pipeline-local-windows-guest.cjs',
 'scripts/lib/tailnet.cjs',
 'scripts/deploy/pipeline-native-cache-adoption.cjs',
 'scripts/deploy/pipeline-native-recovery-contract.cjs',
 'scripts/deploy/pipeline-native-recovery-store.cjs',
 'scripts/deploy/pipeline-operator-config.cjs',
 'scripts/deploy/pipeline-original-host-capacity.cjs',
 'scripts/deploy/pipeline-output-volume.py',
 'scripts/deploy/pipeline-package-root.cjs',
 'scripts/deploy/pipeline-package-store.cjs',
 'scripts/deploy/pipeline-pnpm-import.cjs',
 'scripts/deploy/pipeline-public-worker-publication.cjs',
 'scripts/deploy/pipeline-public-worker-publication.schema.json',
 'scripts/deploy/pipeline-publication-source-admission.cjs',
 'scripts/deploy/pipeline-release-admission.cjs',
 'scripts/deploy/pipeline-release-archive-copy.cjs',
 'scripts/deploy/pipeline-release-authorize.cjs',
 'scripts/deploy/pipeline-resource-lifecycle.cjs',
 'scripts/deploy/pipeline-resource-lifecycle.schema.json',
 'scripts/deploy/pipeline-resource-windows-occurrence.cjs',
 'scripts/deploy/pipeline-runner-endpoint.cjs',
 'scripts/deploy/pipeline-selected-source-cache.cjs',
 'scripts/deploy/pipeline-session-environment.cjs',
 'scripts/deploy/pipeline-source-owner.cjs',
 'scripts/deploy/pipeline-source-reuse.cjs',
 'scripts/deploy/pipeline-storage-paths.cjs',
 'scripts/deploy/pipeline-web-retained-preparation.cjs',
 'scripts/deploy/pipeline-windows-private.cjs',
 'scripts/deploy/pipeline-windows-runtime-publisher.cjs',
 'scripts/deploy/pipeline-windows-runtime-publisher.schema.json',
 'scripts/deploy/public-anthropic-windows-provenance.json',
 'scripts/deploy/public-codex-windows-provenance.json',
 'scripts/deploy/public-dotnet-component-provenance-windows.json',
 'scripts/deploy/public-electron-windows-provenance.cjs',
 'scripts/deploy/public-electron-windows-provenance.json',
 'scripts/deploy/public-nsis-windows-provenance.json',
 'scripts/deploy/public-owned-source-occurrences.json',
 'scripts/deploy/public-release-selection.cjs',
 'scripts/deploy/public-sdk-source-provenance.json',
 'scripts/deploy/public-technical-literal-provenance.json',
 'scripts/deploy/public-update-poll-journal.cjs',
 'scripts/deploy/public-vendor-provenance-windows.json',
 'scripts/deploy/public-windows-runtime-provenance.json',
 'scripts/deploy/public_api_route_provenance.py',
 'scripts/deploy/public_codex_windows_provenance.py',
 'scripts/deploy/public_dotnet_component_provenance.py',
 'scripts/deploy/public_electron_windows_sources.py',
 'scripts/deploy/public_node_provenance.py',
 'scripts/deploy/public_npm_provenance.py',
 'scripts/deploy/public_nsis_windows_provenance.py',
 'scripts/deploy/public_owned_source_occurrences.py',
 'scripts/deploy/public_renderer_literal_provenance.py',
 'scripts/deploy/public_sdk_source_provenance.py',
 'scripts/deploy/public_technical_literal_provenance.py',
 'scripts/deploy/public_vendor_provenance.py',
 'scripts/deploy/public_windows_runtime_provenance.py',
 'scripts/deploy/public_zip_envelope.py',
 'scripts/deploy/release-artifact-retention.cjs',
 'scripts/deploy/release-timings.cjs',
 'scripts/deploy/scan-github-release.py',
 'scripts/deploy/scan-public-native-guest.py',
 'scripts/deploy/shared-chrome-extension-packaging.schema.json',
 'scripts/deploy/shared-release-payload.cjs',
 'scripts/deploy/verify-native-elicitation.cjs',
 'scripts/deploy/windows-electron-inspection.schema.json',
 'scripts/deploy/windows-inactive-publication-retention.cjs',
 'scripts/deploy/windows-inactive-publication-retention.schema.json',
 'scripts/deploy/windows-publication-stage-budget.cjs',
 'scripts/deploy/windows-publication-stage-budget.schema.json',
 'scripts/deploy/windows-release-inspector.cjs',
 'scripts/deploy/windows_electron_inspection.py',
 'scripts/deploy/with-heavy-deploy-lease.js',
 'scripts/deploy/write-customer-windows-manifest.cjs',
 'scripts/dev/deployer-keychain.py',
 'scripts/dev/deployer-secrets.cjs',
 // Authored resources imported by the shared Host bootstrap in Desktop.
 'scripts/deploy/initialize-windows-native-chrome-profile.ps1',
 'scripts/deploy/install-managed-chrome-file-url-policy.sh',
 'scripts/deploy/windows-guest-power-settings.ps1',
 'scripts/vm/windows/complete-new-windows-guest-boot.ps1',
 'scripts/vm/windows/provision-windows-virtual-disk.ps1',
 'scripts/vm/windows/repair-new-windows-virtual-disk-boot.ps1',
]);
const WINDOWS_INSPECTION_INPUTS=Object.freeze([
 'assets/icons/icon.ico',
 'assets/icons/icon-dev.ico',
 'assets/icons/icon-staging.ico',
 // Watch all shipped icon assets; source paths are also bundled into the controller.
 'packages/desktop-app/resources/assets/icons',
 'packages/pipeline-app/scripts/package-pipeline-config.cjs',
 'packages/desktop-app/api/src/services/tool/shared/tool-git.ts',
 // The team edition the API loads at startup, and the types it is given.
 'packages/desktop-app/api/src/edition',
 'packages/edition-spi',
 'ee/packages/team-desktop',
 'packages/desktop-app/api/src/services/chat/chat-history-service.ts',
 'packages/desktop-app/api/src/services/core/file-storage-manager.ts',
 'packages/desktop-app/api/src/services/remote/remote-client-enrollment.ts',
 'packages/desktop-app/api/src/services/remote/remote-session-service.ts',
 'packages/desktop-app/api/src/config/remote-config.ts',
 'packages/desktop-app/api/src/middleware/remote-channel-principal.ts',
 'packages/desktop-app/api/src/routers/model-connections-router.ts',
 'packages/desktop-app/api/src/services/auth/team-email-access.ts',
 'packages/desktop-app/api/src/services/chat/project-directory.ts',
 'packages/desktop-app/api/src/services/devices/native-runtime-operation.ts',
 'packages/desktop-app/api/src/services/devices/native-workspace-request.ts',
 'packages/desktop-app/api/src/services/provider/remote-model-connection-client.ts',
 'packages/desktop-app/api/src/services/remote/private-account-device-channel.ts',
 'packages/desktop-app/api/src/services/devices/task-reassignment-project.ts',
 'packages/desktop-app/api/src/services/provider/model-connection-broker.ts',
 'packages/desktop-app/api/src/services/provider/provider-sync-demand.ts',
 'packages/desktop-app/api/src/services/provider/team-model-account-pool.ts',
 'packages/desktop-app/api/src/services/provider/team-pool-reserve.ts',
 'packages/desktop-app/api/src/services/provider/user-model-connections.ts',
 'packages/desktop-app/api/src/services/remote/account-notification-revisions.ts',
 'packages/desktop-app/api/src/services/remote/notification-presentation-journal.ts',
 'packages/desktop-app/api/src/services/remote/personal-device-enrollment.ts',
 'packages/desktop-app/api/src/services/remote/remote-device-identity.ts',
 'packages/desktop-app/api/src/services/remote/remote-request-replay-guard.ts',
 'packages/desktop-app/api/src/services/remote/team-enrollment-route.ts',
 'packages/desktop-app/api/src/services/remote/team-enrollment-state.ts',
 'packages/desktop-app/api/src/services/remote/team-enrollment-trust.ts',
 'packages/desktop-app/api/src/utils/remote-worker-identity.ts',
 'packages/desktop-app/electron/codex-account-quota.ts',
 'packages/desktop-app/api/src/remote-access-server.ts',
 'packages/desktop-app/api/src/utils/desktop-startup-phase.ts',
 'packages/desktop-app/api/src/utils/browser-extension-runtime.ts',
 'packages/desktop-app/electron/main.ts',
 'packages/desktop-app/electron/computer-use.ts',
 'packages/desktop-app/electron/computer-use-tray.ts',
 'packages/desktop-app/electron/computer-use-browser-setup.ts',
 'packages/desktop-app/electron/aglit-environment-processes.ts',
 'packages/desktop-app/electron/team-admission-prompt.ts',
 'packages/desktop-app/electron/team-notifications.ts',
 'packages/desktop-app/api/src/services/remote/peer-stream-status.ts',
 'packages/desktop-app/api/src/services/remote/team-admission.ts',
 'packages/desktop-app/electron/microphone-cable-setup.ts',
 'packages/desktop-app/electron/windows-launchers.ts',
 'packages/types/schema/api.openapi.yaml',
 'packages/types/schema/public-api.openapi.yaml',
 'packages/desktop-app/api/src/middleware/remote-api-access-security-middleware.ts',
 'packages/desktop-app/api/src/middleware/local-api-guard.ts',
 'packages/desktop-app/api/src/middleware/local-sdk-http-authorization.ts',
 'packages/desktop-app/api/src/services/sdk/local-sdk-authorization.ts',
 'packages/desktop-app/api/src/routers/remote-worker-api-gate.ts',
 'packages/desktop-app/api/src/routers/workspaces-router.ts',
 'packages/desktop-app/api/src/services/chat/invitation-email-sender.ts',
 'packages/desktop-app/api/src/services/core/auto-updater-service.ts',
 'packages/desktop-app/api/src/services/provider/model-proxy-token.ts',
 'packages/desktop-app/api/src/services/task/task-email-relay-service.ts',
 'packages/types/src/i18n/translations/en.ts',
 'packages/types/src/social-links.ts',
 'packages/public-api/src/worker/team-access-catalog-shared.ts',
 'packages/pipeline-app/src/pipeline-controller-manifest.cjs',
 'packages/pipeline-app/src/pipeline-controller-source.cjs',
 'packages/host-app/electron/customer-mac-vendor-consumer.ts',
 'packages/runtime-ui/src/components/CompanyEmailLoginDialog.tsx',
 'packages/runtime-ui/src/components/chat/multi-chat/MiniChatSettingsPopover.tsx',
 'packages/runtime-ui/src/components/settings/AccountSecuritySettings.tsx',
 'packages/runtime-ui/src/lib/publicApiClient.ts',
 'packages/runtime-ui/src/components/settings/SettingsDialog.tsx',
 'packages/shared-ui/src/components/UnmanagedEmployeeSetup.tsx',
 'packages/runtime-ui/src/components/aglit/RemoteEmployeeSelector.model.ts',
 'packages/runtime-ui/src/components/shared/deviceLatestFrame.ts',
 'packages/runtime-ui/src/utils/deviceReachability.ts',
 'packages/runtime-ui/src/components/settings/TeamAccessSettings.tsx',
 'packages/runtime-ui/src/components/settings/FleetHealthSettings.tsx',
 'packages/runtime-ui/src/components/settings/agent-settings-action.ts',
 'packages/runtime-ui/src/hooks/useToolsAPI.ts',
 'packages/sdk/LICENSE',
 'packages/sdk/package.json',
 'packages/sdk/ruby/aglit-ai-sdk-ruby.gemspec',
 'packages/sdk/scripts/publish-go.js',
 'packages/desktop-app/native/windows-audio-capture-helper/WindowsAudioCaptureHelper.csproj',
]);
const WINDOWS_DESKTOP_PIPELINE_INPUTS=Object.freeze([
 'packages/pipeline-app/package.json',
 'packages/pipeline-app/presets',
 'packages/pipeline-app/scripts/build-remote-browser.cjs',
 'packages/pipeline-app/scripts/package-cd-automatic-retry.cjs',
 'packages/pipeline-app/scripts/package-cd-automatic-retry.schema.json',
 'packages/pipeline-app/scripts/package-cd-build-current.cjs',
 'packages/pipeline-app/scripts/package-cd-build-source.cjs',
 'packages/pipeline-app/scripts/package-cd-build-source.schema.json',
 'packages/pipeline-app/scripts/package-cd-capacity-status.cjs',
 'packages/pipeline-app/scripts/package-cd-capacity-wait.schema.json',
 'packages/pipeline-app/scripts/package-cd-command-log.cjs',
 'packages/pipeline-app/scripts/package-cd-dispatcher.cjs',
 'packages/pipeline-app/scripts/package-cd-executions.cjs',
 'packages/pipeline-app/scripts/package-cd-failed-build.cjs',
 'packages/pipeline-app/scripts/package-cd-host-prepackage-failure.cjs',
 'packages/pipeline-app/scripts/package-cd-inspected-command-closure.cjs',
 'packages/pipeline-app/scripts/package-cd-mobile-candidate.cjs',
 'packages/pipeline-app/scripts/package-cd-mobile.cjs',
 'packages/pipeline-app/scripts/package-cd-native-command-closure.cjs',
 'packages/pipeline-app/scripts/package-cd-recovery.cjs',
 'packages/pipeline-app/scripts/package-cd-retry-admission.cjs',
 'packages/pipeline-app/scripts/package-cd-spawn-failure.cjs',
 'packages/pipeline-app/scripts/package-cd-storage.cjs',
 'packages/pipeline-app/scripts/package-cd-store-observations.cjs',
 'packages/pipeline-app/scripts/package-cd-unstarted-build.cjs',
 'packages/pipeline-app/scripts/package-cd-unstarted-build.schema.json',
 'packages/pipeline-app/scripts/package-cd-windows-runner.cjs',
 'packages/pipeline-app/scripts/package-cd.cjs',
 'packages/pipeline-app/scripts/package-pipeline-definition.cjs',
 'packages/pipeline-app/src',
 'packages/pipeline-app/tsconfig.app.json',
 'packages/public-api/infra/scripts/production-evidence.cjs',
 'packages/public-api/infra/scripts/production-receipt.cjs',
 'scripts/deploy/agle-native-command-closure.schema.json',
 'scripts/deploy/apple-notary-credential.cjs',
 'scripts/deploy/github-source-read-bridge.cjs',
 'scripts/deploy/ios-release-window.cjs',
 'scripts/deploy/mobile-release-version.cjs',
 'scripts/deploy/npm-publication-pending.cjs',
 'scripts/deploy/package-cd-capture-reader-policy.cjs',
 'scripts/deploy/package-cd-inspected-command-closure.schema.json',
 'scripts/deploy/package-source-read-transport.cjs',
 'scripts/deploy/package-source-read-transport.schema.json',
 'scripts/deploy/private-device-deployment.cjs',
 'scripts/deploy/public-api-artifact-handoff-policy.cjs',
 'scripts/deploy/public-api-artifact-handoff.cjs',
 'scripts/deploy/public-api-artifact-handoff.schema.json',
 'scripts/deploy/verify-public-api-release-source.cjs',
 'scripts/deploy/windows-source-read-relay.cjs',
 'scripts/vm/mac/customer-vendor-bootstrap.schema.json',
]);
function releaseInputs(packageName,platform,readManifest){
 if(!['host-app','desktop-app'].includes(packageName)||!['mac','win'].includes(platform)||typeof readManifest!=='function')throw Error('release-input-scope');
 const paths=new Set(),seen=new Set();
 const include=(folder,expected)=>{
  if((folder!=='desktop-app/store-controller'&&!/^[a-z0-9][a-z0-9-]*$/.test(folder))||seen.size>=32&&!seen.has(folder))throw Error('release-input-scope');
  if(seen.has(folder))return;seen.add(folder);
  const relative='packages/'+folder,manifest=readManifest(relative+'/package.json');
  if(!manifest||typeof manifest!=='object'||Array.isArray(manifest)||manifest.name!==expected)throw Error('release-input-scope');
  if(packageName==='desktop-app'&&platform==='win'&&folder==='pipeline-app'){
   for(const input of WINDOWS_DESKTOP_PIPELINE_INPUTS)paths.add(input);
  }else paths.add(relative);
  for(const field of ['dependencies','devDependencies','optionalDependencies']){
   const entries=manifest[field]??{};
   if(!entries||typeof entries!=='object'||Array.isArray(entries)||Object.keys(entries).length>512)throw Error('release-input-scope');
   for(const[name,value]of Object.entries(entries)){
    if(typeof value!=='string')throw Error('release-input-scope');
    if(name.startsWith('@aglit-ai/')||/^(?:workspace:|file:|link:)/.test(value)){
     if(!/^@aglit-ai\/[a-z0-9][a-z0-9-]*$/.test(name))throw Error('release-input-scope');
     include(name.slice('@aglit-ai/'.length),name);
    }
   }
  }
 };
 if(packageName==='host-app'){
  let store;
  try{store=readManifest('packages/desktop-app/store-controller/package.json');}catch{/* Historical sources used the original Host importer. */}
  if(store){
   include('desktop-app/store-controller','@aglit-ai/desktop-store-controller');
   paths.add('packages/host-app');
  }else include('host-app','@aglit-ai/host-app');
 }else include(packageName,'@aglit-ai/'+packageName);
 if(packageName==='desktop-app')include('runtime-ui','@aglit-ai/runtime-ui');
 for(const relative of ['assets/icons','patches'])paths.add(relative);
 if(packageName==='desktop-app'){
  paths.add('packages/cli/src/runtime-download.cjs');
  paths.add('packages/cli/src/control.cjs');
  paths.add('packages/cli/src/mini-computer-installation.cjs');
  // The empty Console shows the install command the website shows.
  paths.add('packages/web-app/src/installerCommands.json');
  paths.add('packages/desktop-app/api/src/services/user/account-server-service.ts');
  paths.add('packages/desktop-app/api/src/services/computers/control.ts');
  // Native runtime/workspace inputs already watched by normal package CD.
  for(const relative of ['packages/edition-spi','ee/packages/edition','ee/packages/team-desktop','ee/packages/team-ui','packages/public-api/src/services/company-scope-access-service.ts','packages/public-api/src/worker','packages/public-api/src/core/google-analytics-events.ts','packages/public-api/src/auth/deployment.ts','packages/public-api/src/core/services/user-information-service.ts','packages/public-api/src/core/services/public-user-profile.ts','packages/public-api/src/core/services/account-trial-policy.ts','packages/public-api/src/services/passkey-service.ts','packages/public-api/src/services/session-authority.ts','packages/host-app/electron','packages/desktop-app/scripts/compile-store-controller.cjs','packages/public-api/infra/scripts/verify-remote-ui.cjs','packages/desktop-app/store-controller/managed-viewer-route-policy.ts','packages/host-app/schema/customer-windows-guest-credential-policy.schema.json','packages/host-app/schema/host-generation.schema.json','packages/model-proxy-service/src','packages/host-setup-shared/src/contracts/oauth-proxy-release.cjs','packages/host-setup-shared/src/contracts/oauth-proxy-release.d.cts'])paths.add(relative);
  if(platform==='win')for(const relative of [
   'scripts/deploy/app-store-connect-credential.cjs',
   'scripts/deploy/apple-subscription-review.cjs',
   'scripts/deploy/build-mac-store-runtime.cjs',
   'scripts/deploy/clone-controller-app.py',
   'scripts/deploy/customer-controller-mac-store-entry.schema.json',
   'scripts/deploy/customer-mac-store-development-desktop.cjs',
   'scripts/deploy/customer-mac-store-development-guest.cjs',
   'scripts/deploy/customer-macos-app-icon.cjs',
   'scripts/deploy/macos-app-display-name.cjs',
   'scripts/deploy/package-customer-mac-native-guest.cjs',
   'scripts/deploy/pipeline-mobile-stores.cjs',
   'scripts/vm/mac/customer-factory-qualification/build-supervision.cjs',
  ])paths.add(relative);
  for(const relative of platform==='win'?[...WINDOWS_DEPLOY_INPUTS,...WINDOWS_INSPECTION_INPUTS,'scripts/build','scripts/dev','scripts/install','scripts/sync','scripts/tools','scripts/vm/mac/customer-vendor-consumer.schema.json','packages/chrome-extension',
   'packages/desktop-app/store-controller/managed-viewer-route-policy.ts',
   'packages/cli/bin',
   'packages/cli/src',
   'packages/cli/package.json',
   'packages/cli/README.md',
   'packages/host-app/package.json',
   'packages/host-app/schema/customer-windows-guest-credential-policy.schema.json',
   'packages/host-app/schema/host-generation.schema.json',
  ]:['scripts','packages/chrome-extension'])paths.add(relative);
 }else{
  // These relative/native imports are outside host-app's npm dependency graph.
  paths.add('packages/desktop-app/api/src/services/user/account-server-service.ts');
  paths.add('packages/desktop-app/api/src/services/computers/control.ts');
  paths.add('packages/desktop-app/api/src/services/computers/vm.ts');
  paths.add('packages/desktop-app/api/src/services/devices/operations-health-db.cjs');
  paths.add('packages/model-proxy-service/src/oauth-proxy-library.ts');
  paths.add('packages/model-proxy-service/src/grok-browser-oauth.ts');
  paths.add('packages/model-proxy-service/src/codex-account-models.ts');
  paths.add('packages/model-proxy-service/src/muse-device-authorization.ts');
  paths.add('packages/runtime-api/provider/response-tools.cjs');
  // Pure provider catalog and pinned release metadata imported by the Host.
  paths.add('packages/runtime-api/provider/codex-model-catalog.cjs');
  paths.add('packages/runtime-api/provider/codex-release.json');
  // Windows process identity module; the dispatcher and publication owner listed here import it.
  paths.add('packages/pipeline-app/src/windows-process-native.cjs');
  for(const relative of ['packages/host-setup-shared','packages/types','scripts/vm/'+(platform==='mac'?'mac':'windows'),'scripts/sync','scripts/dev','scripts/install','packages/desktop-app/scripts/utils/build-info-fingerprint.js','packages/desktop-app/scripts/utils/customer-oauth-proxy-resources.cjs','packages/desktop-app/scripts/utils/pe-authenticode.cjs','packages/desktop-app/scripts/utils/windows-artifact-signing.cjs','packages/desktop-app/scripts/utils/windows-artifact-signing.ps1'])paths.add(relative);
  for(const relative of platform==='win'?[...WINDOWS_DEPLOY_INPUTS,...WINDOWS_INSPECTION_INPUTS]:['scripts/deploy','scripts/lib/tailnet.cjs'])paths.add(relative);
  if(platform==='mac')paths.add('packages/desktop-app/electron-builder.mac-development.config.cjs');
  paths.add('packages/desktop-app/scripts/compile-store-controller.cjs');
  paths.add('packages/desktop-app/scripts/build-store-controller.cjs');
  paths.add('packages/desktop-app/scripts/generate-managed-viewer-policy.mjs');
  paths.add('packages/desktop-app/store-controller');
  paths.add('packages/desktop-app/controller-support');
  // The retained native release entry points also load platform-specific tooling
  // that lives outside the controller package's workspace.
  for(const relative of [
   'packages/desktop-app/controller-dev/host-source-transport.cjs',
   'packages/desktop-app/controller-dev/start-mac-host.cjs',
   'packages/desktop-app/controller-dev/watch-mac-host.cjs',
   'packages/pipeline-app/src/pipeline-agent-candidate.cjs',
   ...(platform==='win'?[
   'packages/desktop-app/api/src/services/computers/vm.ts',
   'packages/desktop-app/api/src/services/computers/model.ts',
   'packages/desktop-app/electron/desktop-mac-vm-module.ts',
   'packages/desktop-app/electron/desktop-windows-vm-module.ts',
   'packages/desktop-app/controller-dev/windows-installer-console.ts',
   'packages/desktop-app/api/src/services/sdk/computer-use-control.ts',
   'packages/desktop-app/electron/vm-error-chain.ts',
   'packages/desktop-app/scripts/cd-native-inputs-mac-store.schema.json',
   'packages/desktop-app/scripts/cd-native-inputs.cjs',
   'packages/desktop-app/scripts/cd-native-source.cjs',
   'packages/desktop-app/scripts/cd-native-inputs.schema.json',
   'packages/desktop-app/scripts/cd-native-inputs-v2.schema.json',
   'packages/desktop-app/scripts/cd-native-yaml.cjs',
   'scripts/deploy/app-store-connect-credential.cjs',
   'scripts/deploy/apple-subscription-review.cjs',
   'scripts/deploy/pipeline-mobile-stores.cjs',
   'scripts/vm/mac/customer-factory-qualification/build-supervision.cjs',
   ]:[
   'packages/desktop-app/scripts/build-windows-profile-acl.cjs',
   'packages/desktop-app/schema/windows-store-identity.schema.json',
   'packages/desktop-app/scripts/bundled-windows-guest.cjs',
   'packages/desktop-app/scripts/run-windows-native-compiler.cjs',
   'packages/desktop-app/scripts/windows-native-build-require.cjs',
   'packages/desktop-app/scripts/windows-store-options.cjs',
   ]),
  ])paths.add(relative);
  for(const name of ['customer-mac-factory-consumer.schema.json','customer-mac-factory-runtime-handoff.schema.json','customer-tart-bootstrap-transport.schema.json','customer-tart-lifetime.schema.json'])
   paths.add('packages/desktop-app/electron/'+name);
  for(const name of ['customer-windows-guest-credential-policy.schema.json','host-generation.schema.json'])
   paths.add('packages/desktop-app/schema/'+name);
  paths.add('scripts/deploy/store-controller-toolchain.cjs');
  paths.add('packages/desktop-app/windows-store-identity.json');
  if(platform==='win'){
   for(const input of [
    'native/windows-profile-acl.cpp',
    'schema/windows-native-compiler.schema.json','schema/windows-openvmm-assets.schema.json',
    'scripts/build-windows-profile-acl.cjs','scripts/build-windows-openvmm-assets.cjs',
    'scripts/run-windows-native-compiler.cjs','scripts/run-windows-native-compiler.ps1',
    'scripts/windows-openvmm-pins.cjs','scripts/windows-native-build-require.cjs',
    'schema/windows-store-identity.schema.json',
    'scripts/windows-store-options.cjs',
    'resources/windows-store-manifest.xml','resources/installer.nsh',
    'resources/customer-windows-unattended.xml','resources/customer-windows-postinstall.cmd',
    'electron-builder.windows-controller.config.cjs',
    'schema/managed-windows-assets.schema.json','scripts/windows-host-execution.cjs',
   ])paths.add('packages/desktop-app/'+input);
  }
  // The VM implementation is shared with the existing thin Store controller.
  for(const name of ['customer-vm-controller-main.ts','customer-controller-storage.ts','customer-controller-storage-preparation.ts','customer-local-os-owner.ts','customer-mac-store-consumer.ts','customer-mac-store-custody.ts','customer-windows-setup.ts','customer-windows-guest-runtime.ts','customer-mac-store-runtime.ts','customer-development-guest-baseline.ts','customer-mac-store-enrollment.ts','customer-mac-guest-authority.ts','local-mac-guest.ts','customer-mac-store-image.ts','customer-windows-custody.ts','customer-windows-openvmm-custody.ts','desktop-windows-vm-runtime.ts','customer-host-package.ts','customer-cli-bootstrap.ts','customer-windows-native.ts','customer-windows-acquisition.ts','customer-windows-iso.ts','customer-windows-setup-main.ts','customer-windows-setup-storage.ts','customer-windows-host-transport.ts','customer-windows-openvmm-assets.ts','customer-windows-profile-acl.ts','customer-windows-private-custody.ts','windows-npm-guest-application.ts'])paths.add('packages/desktop-app/electron/'+name);
  // customer-mac-store-runtime.ts reports VM failures through this shared helper.
  paths.add('packages/desktop-app/electron/vm-error-chain.ts');
  // customer-mac-store-custody.ts signs host VM access grants with this shared format.
  paths.add('packages/desktop-app/electron/mini-computer-host-access.ts');
  // prepare-signed-computer-use-container.cjs reads the macOS usage descriptions from this manifest.
  paths.add('packages/desktop-app/package.json');
  // It also checks the Electron it copies against this reviewed file inventory.
  paths.add('packages/desktop-app/scripts/customer-dev-electron-v43.8.1-darwin-arm64.json');
  if(platform==='mac'){
   paths.add('packages/desktop-app/native/mac-store-vm-engine.swift');
   paths.add('packages/desktop-app/electron-builder.customer.config.cjs');
   paths.add('packages/desktop-app/resources/entitlements.customer-controller.plist');
   for(const name of ['entitlements.mac-store.plist','entitlements.mac-store-inherit.plist','entitlements.mac-store-engine.plist','PrivacyInfo.mac-store.xcprivacy'])
    paths.add('packages/desktop-app/resources/'+name);
   for(const name of [
    'cd-native-source.cjs',
    'mac-store-public-payload.cjs','cd-native-yaml.cjs',
    'host-yaml-package.json','host-yaml-pnpm-lock.yaml','cd-native-inputs.cjs',
    'cd-native-inputs.schema.json','cd-native-inputs-v2.schema.json','cd-native-inputs-mac-store.schema.json',
   ])
    paths.add('packages/desktop-app/scripts/'+name);
  }
  if(platform==='win'){
   // Host bundles the same fixed clone source even when the Windows branch never executes it.
   paths.add('scripts/deploy/clone-controller-app.py');
   paths.add('packages/desktop-app/native');
   // Public fleet exclusions derive from this registry; full setup copies this signer.
   paths.add('scripts/tools/aglit-codex-signed-proxy.js');
   // Windows checks the mirrored vendor contracts.
   paths.add('scripts/vm/mac/customer-vendor-bootstrap.schema.json');
   paths.add('scripts/vm/mac/customer-vendor-consumer.schema.json');
   // Exact physical Pipeline inputs bundled/pinned by host-app/scripts/compile.cjs.
   // Other Pipeline UI/controller source does not enter the Windows Host artifact.
   for(const relative of [
    'packages/pipeline-app/package.json',
    'packages/pipeline-app/scripts/package-cd-command-log.cjs',
    'packages/pipeline-app/scripts/package-cd-dispatcher.cjs',
    'packages/pipeline-app/scripts/package-cd-storage.cjs',
    'packages/pipeline-app/scripts/package-cd-windows-runner.cjs',
    'packages/pipeline-app/scripts/package-pipeline-definition.cjs',
    'packages/pipeline-app/src/pipeline-agent-acceptance.schema.json',
    'packages/pipeline-app/src/device-pipeline-command-entry.cjs',
    'packages/pipeline-app/src/device-pipeline-command.cjs',
    'packages/pipeline-app/src/device-storage-reclaim.cjs',
    'packages/pipeline-app/src/device-pipeline-execution-context.cjs',
    'packages/pipeline-app/src/device-pipeline-local-context.schema.json',
    'scripts/deploy/pipeline-host-capacity-sdk.cjs',
    'packages/pipeline-app/src/device-pipeline-local-execution.cjs',
    'packages/pipeline-app/src/device-pipeline-local-execution.schema.json',
    'packages/pipeline-app/src/device-pipeline-repository.cjs',
    'packages/pipeline-app/src/device-pipeline-result.cjs',
    'packages/pipeline-app/src/package-cd-report.cjs',
    'packages/pipeline-app/src/pipeline-build-source.cjs',
    'packages/pipeline-app/src/pipeline-build-source.schema.json',
    'packages/pipeline-app/src/pipeline-config.cjs',
    'packages/pipeline-app/src/pipeline-open-runs.cjs',
   ])paths.add(relative);
  }
 }
 return Object.freeze([...paths].sort());
}
function affectsRelease(inputs,file){
 if(!Array.isArray(inputs)||typeof file!=='string'||!file||file.length>4096||file.startsWith('/')||file.includes('\\')||/[\x00-\x1f\x7f]/.test(file)||file.split('/').some(part=>part==='.'||part==='..'||!part))throw Error('release-input-scope');
 // Package documents/skills may be shipped resources. Only repository guidance
 // and conventional root documentation can prove no distributable input changed.
 if(/^(?:docs|skills|\.agents)\//.test(file)||file==='AGENTS.md'||/^(?:README|CHANGELOG|CONTRIBUTING)(?:\.(?:md|mdx|rst|txt))?$/i.test(file))return false;
 return inputs.some(prefix=>file===prefix||file.startsWith(prefix+'/'))||/^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|nx\.json|tsconfig[^/]*|\.npmrc|\.nvmrc)$/.test(file);
}
// Build boundaries pass the actual authored compiler/copied/tool-roster paths.
// This is coverage only; it grants no file, artifact or publication admission.
function assertReleaseInputCoverage(inputs,files){
 if(!Array.isArray(inputs)||!Array.isArray(files)||files.length===0||files.length>10000)throw Error('release-input-coverage');
 for(const file of files)if(!affectsRelease(inputs,file))throw Error('release-input-uncovered');
}
function assertWindowsToolInputCoverage(files){assertReleaseInputCoverage([...WINDOWS_DEPLOY_INPUTS,...WINDOWS_INSPECTION_INPUTS],files);}
module.exports={releaseInputs,affectsRelease,assertReleaseInputCoverage,assertWindowsToolInputCoverage};
