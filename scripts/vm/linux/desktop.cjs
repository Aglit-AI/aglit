// Appended to the compiled LinuxDesktopAutomation module and run inside the VM.
async function desktopCommand([action, ...args]) {
  const desktop = new module.exports.LinuxDesktopAutomation();
  switch (action) {
    case 'windows':
      return desktop.getWindows(args[0]);
    case 'displays':
      return desktop.getDisplays();
    case 'click':
      if (args.length !== 2 || !args.every(n => /^\d+$/.test(n))) break;
      return desktop.click(Number(args[0]), Number(args[1]), 'left');
    case 'type':
      if (args.length !== 1) break;
      return desktop.type(args[0]);
    case 'key':
      if (args.length !== 1) break;
      await desktop.keyEvent(args[0], 'down');
      return desktop.keyEvent(args[0], 'up');
    default:
      break;
  }
  throw Error('Choose windows [app], displays, click X Y, type TEXT or key NAME');
}

desktopCommand(process.argv.slice(2)).then(value => {
  if (value !== undefined) console.log(JSON.stringify(value, null, 2));
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
