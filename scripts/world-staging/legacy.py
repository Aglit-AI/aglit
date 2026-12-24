"""Keep the game team's one-argument private release working until migration."""
import hashlib, json, os, pathlib, re, shutil, subprocess, sys, time, urllib.request
P = pathlib.Path
base = P(__file__).resolve().parent
ts = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
job = 'gui/%s/ai.aglit.world-staging' % os.getuid()

def require(ok):
    if not ok:
        raise ValueError('Private Staging deployment refused')

def sha(name):
    p = P(name)
    require(p.is_file() and not p.is_symlink())
    return hashlib.sha256(p.read_bytes()).hexdigest()

def check():
    require(P.cwd()==P.home()/'.aglit-world-staging' and os.getuid()!=0)
    require(not P('/Library/Aglitica/staging').exists())
    require(sha('boot')=='d80a0221c54ce72084126820196c250d9cb4c57a11e64451adadcfd08f9d1577')
    require(sha('kernel')=='9704c5270982d8e4fabf85a9aa3a0457c130c582be47ec1b8396e784486a779a')
    require(sha('bridge.mjs')==sha(base/'bridge.mjs'))
    origin=P('game-origin').read_text().strip()
    require(re.fullmatch(r'https://[a-z0-9-]+[.][a-z0-9-]+[.]ts[.]net:8443',origin))
    a,b=[json.loads(subprocess.check_output([ts,k,'status','--json'],timeout=6)) for k in ('serve','funnel')]
    require(a==b and not any(a.get('AllowFunnel',{}).values()) and not a.get('Foreground')
            and not a.get('Services') and a['Web'][origin[8:]]=={'Handlers':{'/':{'Proxy':'http://127.0.0.1:58182'}}})
    return origin

def allowed(slot):
    meta=json.loads(P(slot+'.json').read_text())
    blocked=P('blocked.txt')
    deny=blocked.read_text().split() if blocked.exists() else []
    require(meta['origin']==origin and meta['environment']=='staging' and meta['sha256']==sha(slot+'.gz'))
    require(meta['sha256'] not in deny and meta['version'] not in deny and meta['version']!='echo')
    return meta

def swap(src,dst):
    meta=allowed(src)
    for suffix in ('.gz','.json'):
        shutil.copyfile(src+suffix,'transfer.tmp')
        os.replace('transfer.tmp',dst+suffix)
    require(allowed(dst)==meta)

def restart():
    check()
    meta=allowed('current')
    subprocess.run(['launchctl','kickstart','-k',job],check=True)
    for i in range(15):
        time.sleep(1)
        try:
            s=subprocess.check_output(['curl','--noproxy','*','-fsS','--max-time','2','http://127.0.0.1:58182/health'])
            h=json.loads(s)
            if h.get('ok') is True and h.get('version')==meta['version']: return
        except (ValueError,subprocess.CalledProcessError): pass
    raise RuntimeError('Staging readiness failed')

origin=check()
arg,=sys.argv[1:]
if arg=='rollback': allowed('previous')
if arg!='rollback':
    root=P(arg).resolve(strict=True)
    cfg=json.loads((root/'server/hosted.json').read_text())
    require(cfg['origin']==origin and cfg.get('environment','staging')=='staging')
    require(re.fullmatch('[0-9a-f]{7,40}',cfg['version']))
    subprocess.run(['/bin/bash',str(base/'pack.sh'),str(root)],check=True)
    P('candidate.json').write_text(json.dumps(dict(environment='staging',origin=origin,
        version=cfg['version'],sha256=sha('candidate.gz'))))
    allowed('candidate')
    if P('current.json').exists():
        swap('current','previous')
    else:
        require(sha('current.gz')=='50e8c9a8be481b60d7497cfd9fc0e027c78c0561ea8613df592aadb3e41cb706')
        P('current.json').write_text(json.dumps(dict(environment='staging',origin=origin,
            version='7a0bf4e',sha256=sha('current.gz'))))
        swap('current','previous')
try:
    swap('previous' if arg=='rollback' else 'candidate','current')
    restart()
except Exception:
    try:
        swap('previous','current')
        restart()
    except Exception:
        subprocess.run(['launchctl','bootout',job],check=True)
    raise
