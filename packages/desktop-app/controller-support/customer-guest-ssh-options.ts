export type CustomerGuestSshConnectionOptions={vmId:string;sshIdentityFile:string;sshKnownHostsFile:string};

export function customerGuestSshOptions(options: Readonly<CustomerGuestSshConnectionOptions>, phase: 'control' | 'bootstrap' = 'control'): string[] {
  return [
    '-F', '/dev/null', '-T', '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'IdentityAgent=none',
    '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no',
    // No ambient forwarding configuration is read. Source-owned callers may add
    // their fixed -L/-R tunnel, so do not clear command-line forwarding here.
    '-o', 'ForwardAgent=no',
    // Bootstrap remains cancellable by its native owner; a slow cold guest
    // must not fail the installer at an arbitrary eight-second SSH handshake.
    '-o', 'BatchMode=yes', '-o', phase === 'bootstrap' ? 'ConnectTimeout=0' : 'ConnectTimeout=8', '-o', 'StrictHostKeyChecking=yes',
    // -o values use ssh_config parsing even when passed as one argv item.
    // Quote the known-hosts path and pass the identity as its own -i argument.
    '-o', `UserKnownHostsFile="${options.sshKnownHostsFile.replace(/["\\]/g, '\\$&')}"`,
    '-i', options.sshIdentityFile, '-o', 'IdentitiesOnly=yes',
    '-o', `HostKeyAlias=aglit-guest-${options.vmId}`,
  ];
}

export const shellQuote = (value: string): string => "'" + value.replace(/'/g, "'\\''") + "'";
