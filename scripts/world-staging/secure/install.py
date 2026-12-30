"""Write service definitions only. No account creation or job registration."""
import plistlib,sys
from pathlib import Path
def profile(base,env,role):
    bridge={'dev':58282,'production':58382}[env]
    listen={'bridge':bridge,'gateway':bridge+2,'login':bridge+1}[role]
    read={'bridge':['boot','current.gz','kernel','journeys.img','vm.lock'],
          'gateway':['manifest.json','policy.mjs','route','enabled','disabled','draining'],
          'login':[]}[role]
    literals=' '.join(f'(literal "{base}/{n}")' for n in ['node',role+'.mjs',*read])
    parents=' '.join(f'(literal "{p}")' for p in Path(base).parents)
    rules=f"""(version 1)
(deny default)
(import "system.sb")
(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.trustd"))
(allow sysctl-read)
(allow file-read-metadata file-test-existence {parents} (literal "{base}"))
(allow file-read* file-test-existence {literals} (literal "{base}") (literal "/dev/urandom") (literal "/dev/random"))
(allow file-write-data (literal "/dev/null"))
(allow process-exec file-map-executable (literal "{base}/node"))
(allow network-bind network-inbound (local tcp "localhost:{listen}"))
"""
    if role=='bridge':
        rules+=f"""(allow process-fork)
(allow process-exec file-map-executable (literal "{base}/boot"))
(allow signal (target children))
(allow file-write-create (literal "{base}/vm.lock"))
(allow file-write-data (literal "{base}/vm.lock") (literal "{base}/journeys.img"))
(allow mach-lookup (global-name "com.apple.Virtualization.VirtualMachine"))
"""
    elif role=='gateway':
        rules+=f'(allow network-outbound (remote tcp "localhost:{bridge}") (remote tcp "localhost:{bridge+1}"))'
    # Login has no internet permission until a separately reviewed egress filter exists.
    return rules

env,=sys.argv[1:]
if env not in ('dev','production'):sys.exit(2)
base='/Library/Aglitica/'+env
for role in ('bridge','gateway','login','daily','guard'):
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
        user='_ag'+env[0]+'_'+role
        profile_text=profile(base,env,role)
        job.update(UserName=user,GroupName=user,RunAtLoad=True,KeepAlive=True,ExitTimeOut=30,
                   ProgramArguments=['/usr/bin/env','-i','HOME=/var/empty','PATH=/usr/bin:/bin',
                                     '/usr/bin/sandbox-exec','-p',profile_text,
                                     base+'/node','--disable-sigusr1',base+'/'+role+'.mjs',env],
                   StandardErrorPath=base+'/'+role+'.log')
    if role=='login':job.update(Disabled=True,RunAtLoad=False,KeepAlive=False)
    with open(name+'.plist','xb') as f:
        plistlib.dump(job,f)
