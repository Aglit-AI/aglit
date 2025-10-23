#!/usr/bin/env ts-node
import 'reflect-metadata';
import { InstallAppTool } from '../src/services/tool/first-party-providers/desktop/tools/install-app';
import { DesktopService } from '../src/services/tool/first-party-providers/desktop/desktop-service';

async function testURLInstallation() {
  console.log('E2E Test: InstallAppTool with URL Download');
  console.log('');

  const testURL = 'https://download.gimp.org/pub/gimp/v3.0/macos/gimp-3.0.6-arm64.dmg';

  console.log('Test Parameters:');
  console.log('  URL:', testURL);
  console.log('  Expected: Download DMG and install GIMP');
  console.log('');

  const desktopService = new DesktopService();
  const tool = new InstallAppTool(desktopService);

  console.log('Initializing tool...');
  console.log('  Tool initialized');
  console.log('');

  console.log('Starting download and installation...');
  console.log('');

  try {
    const startTime = Date.now();

    const result = await tool.execute({
      dmgPath: testURL,
    });

    const duration = ((Date.now() - startTime) / 1000).toFixed(2);

    console.log('');
    console.log('Test Result:');
    console.log('');
    console.log('  Duration:', duration, 's');
    console.log('  Status:', result.isError ? 'Failed' : 'Success');
    console.log('');

    if (result.content && result.content[0]) {
      console.log('Output:');
      console.log('-----------------------------------------------------');
      console.log(result.content[0].text);
      console.log('-----------------------------------------------------');
      console.log('');
    }

    if (result._meta) {
      const meta = (result._meta as any).data;
      if (meta) {
        console.log('Metadata:');
        console.log('  App Name:', meta.appName);
        console.log('  Destination:', meta.destinationPath);
        console.log('  Replaced existing:', meta.replaced ? 'Yes' : 'No');
        console.log('  Timestamp:', meta.timestamp);
        console.log('');
      }
    }

    if (result.isError) {
      console.log('TEST FAILED');
      console.log('');
      process.exit(1);
    } else {
      console.log('TEST PASSED - App downloaded and installed successfully!');
      console.log('');
      console.log('Key Features Tested:');
      console.log('  - URL detection');
      console.log('  - File download with progress tracking');
      console.log('  - DMG mounting and installation');
      console.log('  - Cleanup of temporary files');
      console.log('');
      process.exit(0);
    }
  } catch (error: any) {
    console.log('');
    console.error('TEST FAILED with exception:');
    console.log('');
    console.error('  Error:', error.message);

    if (error.stack) {
      console.error('');
      console.error('Stack trace:');
      console.error(error.stack);
    }

    console.log('');
    process.exit(1);
  }
}

testURLInstallation().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
