'use strict';

const actions = {
  'devices-discover': 'discover_devices',
  'devices-attached': 'list_devices',
  'devices-interfaces': 'list_device_interfaces',
  'devices-attach': 'attach_device',
  'devices-detach': 'detach_device',
  'devices-register': 'register_device',
};

function deviceRequest(input) {
  const action = Object.hasOwn(actions, input.action) ? actions[input.action] : undefined;
  if (!action) throw Error('Unknown device command');
  if (['devices-attach','devices-detach'].includes(input.action)) {
    if (typeof input.device_id !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.device_id))
      throw Error('Use the exact registered device ID from devices discover');
    return {action, device_id: input.device_id};
  }
  if (input.action === 'devices-register') {
    if (typeof input.registration !== 'string' || Buffer.byteLength(input.registration) > 32768)
      throw Error('Provide a device registration JSON object of at most 32 KiB');
    const registration = JSON.parse(input.registration);
    const fields = ['device_key','display_name','kind','app_id','window_id','control_interface'];
    if (!registration || typeof registration !== 'object' || Array.isArray(registration) ||
        Object.keys(registration).some(key => !fields.includes(key)))
      throw Error('Registration accepts only device_key, display_name, kind, app_id, window_id and control_interface');
    return {action, ...registration};
  }
  return {action};
}

async function deviceCommand(control, command, deviceId, values) {
  let fields = {};
  if (command === 'devices-register') {
    if (!values.file) throw Error('Provide DEVICE_ID or --file JSON_FILE to register a device');
    const fs = require('node:fs');
    const file = require('node:path').resolve(values.file);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32768)
      throw Error('Registration file must be a regular JSON file of at most 32 KiB');
    fields.registration = fs.readFileSync(file, 'utf8');
  } else if (deviceId) fields.device_id = deviceId;
  // Check shape before contacting the runtime; the host also validates the
  // generated p1_employee schema before invoking its canonical service.
  deviceRequest({action:command, ...fields});
  try { return await control(command, fields); }
  catch (error) {
    if (error.message === 'Unknown Computer Use command or field')
      throw Error('The running Computer Use runtime does not support device registration yet. Update this same environment through its normal updater, or request native source adoption for Dev. Existing devices were preserved.');
    throw error;
  }
}

module.exports = {deviceRequest, deviceCommand};
