"""Write service definitions only. No account creation or job registration."""
import plistlib,sys
from pathlib import Path
env,=sys.argv[1:]
if env not in ('dev','staging','production'):sys.exit(2)
base='/Library/Aglitica/'+env
for role in ('bridge','gateway','daily','guard'):
    name='ai.aglit.aglitica.'+env+'.'+role
    job=dict(Label=name,WorkingDirectory=base,Umask=0o077,ProcessType='Background',
             ThrottleInterval=10,SoftResourceLimits=dict(NumberOfFiles=1536))
    if role=='guard':
        job.update(RunAtLoad=True,KeepAlive=True,
                   ProgramArguments=['/usr/bin/env','-i','HOME=/var/root','PATH=/usr/bin:/bin',
                                     base+'/node',base+'/guard.mjs',env,'private'],
                   StandardErrorPath=base+'/guard.log')
    elif role=='daily':
        job.update(ProgramArguments=['/bin/bash',base+'/operator/secure/daily.sh',env],
                   StartCalendarInterval=dict(Hour=4,Minute=15))
    else:
        port = {'dev':58282,'staging':58182,'production':58382}[env]
        profile = """(version 1)
(allow default)
(deny network-outbound)
(deny file-read* file-write* (subpath "/Users") (subpath "/var/root") (subpath "/private/var/root"))
(deny mach-lookup (global-name "com.apple.securityd"))
"""
        if role=='gateway':
            profile += f'(allow network-outbound (remote tcp "localhost:{port}"))'
        job.update(UserName='_aglitica_'+env,GroupName='_aglitica_'+env,RunAtLoad=True,KeepAlive=True,
                   ProgramArguments=['/usr/bin/env','-i','HOME=/var/empty','PATH=/usr/bin:/bin',
                                     '/usr/bin/sandbox-exec','-p',profile,
                                     base+'/node','--disable-sigusr1',base+'/'+role+'.mjs',env],
                   StandardErrorPath=base+'/'+role+'.log')
    with open(name+'.plist','xb') as f:
        plistlib.dump(job,f)
