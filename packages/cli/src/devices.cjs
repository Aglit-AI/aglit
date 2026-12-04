'use strict';

const actions = {
  'devices-discover': 'discover_devices',
  'devices-attached': 'list_devices',
  'devices-interfaces': 'list_device_interfaces',
  'devices-attach': 'attach_device',
  'devices-detach': 'detach_device',
  'devices-register': 'register_device',
};

function isDeviceCommand(command) {
  return Object.hasOwn(actions, command);
}

function deviceRequest(input) {
  const action = isDeviceCommand(input.action) ? actions[input.action] : undefined;
  if (!action) throw Error('Unknown device command');
  if (['devices-attach','devices-detach'].includes(input.action)) {
    if (typeof input.device_id !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.device_id))
      throw Error('Use the exact registered device ID from devices discover');
    return {action, device_id: input.device_id};
  }
  if (input.action === 'devices-register') {
    if (typeof input.registration !== 'string' || Buffer.byteLength(input.registration) > 32768)
      throw Error('Provide a device registration JSON object of at most 32 KiB');
    let registration;
    try { registration = JSON.parse(input.registration); }
    catch { throw Error('Device registration must contain valid JSON'); }
    const fields = ['device_key','display_name','kind','app_id','window_id','control_interface'];
    if (!registration || typeof registration !== 'object' || Array.isArray(registration) ||
        Object.keys(registration).some(key => !fields.includes(key)))
      throw Error('Registration accepts only device_key, display_name, kind, app_id, window_id and control_interface');
    return {action, ...registration};
  }
  return {action};
}

function registrationFile(filename) {
  const fs = require('node:fs');
  const file = require('node:path').resolve(filename);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32768)
    throw Error('Registration file must be a regular JSON file of at most 32 KiB');
  return fs.readFileSync(file, 'utf8');
}

async function registrationFromWindow(control, values) {
  const { app, window, key, name, kind = 'peripheral' } = values;
  if (!app || app.length > 1024 || !/^[1-9][0-9]{0,15}$/.test(window ?? '') ||
      !/^[A-Za-z0-9._-]{1,80}$/.test(key ?? '') || !name?.trim() || name.trim().length > 120 ||
      !['printer', 'peripheral'].includes(kind))
    throw Error('Use devices register --app APP_ID --window WINDOW_ID --key DEVICE_KEY --name NAME [--kind printer|peripheral], devices register DEVICE_ID, or devices register --file JSON_FILE');

  const result = await control('devices-interfaces', {});
  const interfaces = result?.interfaces;
  const surfaces = Array.isArray(interfaces) ? interfaces.filter(surface => surface?.app_id === app && surface.window_id === window) : [];
  if (surfaces.length !== 1 || !surfaces[0].control_interface)
    throw Error('Open the control window on this computer and use its current app and window IDs from devices interfaces');
  return JSON.stringify({
    device_key: key,
    display_name: name.trim(),
    kind,
    app_id: app,
    window_id: window,
    control_interface: surfaces[0].control_interface,
  });
}

async function deviceCommand(control, command, deviceId, values) {
  const fields = deviceId ? { device_id: deviceId } : {};
  if (values.file !== undefined && ['app', 'window', 'key', 'name', 'kind'].some(flag => values[flag] !== undefined))
    throw Error('Choose --file or the app window flags for device registration');
  try {
    if (command === 'devices-register')
      fields.registration = values.file !== undefined ? registrationFile(values.file) : await registrationFromWindow(control, values);
    // Check shape before contacting the runtime; the host also validates the
    // generated p1_employee schema before invoking its canonical service.
    deviceRequest({ action: command, ...fields });
    return await control(command, fields);
  } catch (error) {
    if (error.message === 'Unknown Computer Use command or field')
      throw Error('The running Computer Use runtime does not support device registration yet. Update this same environment through its normal updater, or request native source adoption for Dev. Existing devices were preserved.');
    throw error;
  }
}

module.exports = { deviceRequest, deviceCommand, isDeviceCommand };
