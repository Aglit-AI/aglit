"""Trusted local release operator only. Never run inside the game service."""
import hashlib, json, mimetypes, os, re, shutil, stat, subprocess, sys, time
from pathlib import Path as P
from urllib.request import Request, build_opener, ProxyHandler, HTTPRedirectHandler

ports = {'dev': (58282,8446), 'staging': (58182,8443), 'production': (58382,8443)}
def require(test):
    if not test:
        raise ValueError('Release policy rejected input')

def digest(file):
    require(file.is_file() and not file.is_symlink())
    with file.open('rb') as stream:
        return hashlib.file_digest(stream,'sha256').hexdigest()

def write(file,data):
    temp = file.with_suffix('.new')
    with temp.open('x') as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    if file.name in ('enabled','manifest.json'):
        os.chown(temp,os.getuid(),P.cwd().stat().st_gid)
        temp.chmod(0o640)
    temp.replace(file)

def verify_runtime(config):
    for name in ['boot','kernel','bridge.mjs','gateway.mjs','policy.mjs','guard.mjs','node']:
        require(config['runtime'][name] == digest(P(name)))
    require(config['runtime']['kernel']=='106178e113a708f07b85e1e8280de6c14b5514dc6ced26981beab2e3661f1957')

def manifest(root,cfg,image):
    game=json.loads((root/'server/hosted.json').read_text())
    require(game['origin']==cfg['origin'] and game['frame']==cfg['frames'])
    require(game.get('environment')==cfg['env'])
    require(type(game.get('public')) is bool and (not game.get('public') or cfg['env']=='production'))
    if cfg['env']=='production':
        require(game.get('environment')=='production' and game.get('preview') is False)
        require(game.get('forwarded') is True and game.get('public',False) is cfg.get('public',False))
    require(re.fullmatch('[a-f0-9]{7,40}',game['version']))
    require((root/'server/index.mjs').is_file())
    files={}
    for file in root.rglob('*'):
        rel=file.relative_to(root).as_posix()
        if not file.is_file() or not (rel=='index.html' or rel.startswith(('src/','assets/'))):
            continue
        if any(not re.fullmatch('[a-zA-Z0-9_][a-zA-Z0-9_.-]*',s) or
               s.lower() in ('server','node_modules','tools') for s in rel.split('/')):
            continue
        ext=file.suffix.lower()
        if ext not in '.html .js .css .json .png .jpg .webp .svg .glb .vrm .bin .wasm .woff2 .mp3 .m4a .ogg .wav'.split():
            continue
        size=file.stat().st_size
        require(size<=8388608)
        files['/'+rel]=dict(sha256=digest(file),size=size,type=mimetypes.guess_type(rel)[0] or 'application/octet-stream')
    files['/']=files['/index.html']
    return dict(env=cfg['env'],origin=cfg['origin'],frames=cfg['frames'],version=game['version'],
                hash=digest(image),runtime=cfg['runtime'],files=files,public=game.get('public',False))

def safe(cfg,image,meta):
    require(meta['env']==cfg['env'] and meta['origin']==cfg['origin'] and meta['frames']==cfg['frames'])
    require(meta.get('public',False) is cfg.get('public',False))
    require(not meta.get('public') or cfg['env']=='production')
    require(meta['runtime']==cfg['runtime'] and digest(image)==meta['hash'])
    require(meta['hash'] in cfg['approved'] and meta['hash'] not in cfg['blocked'])
    require(meta['version'] not in cfg['blocked'])

def close():
    P('enabled').unlink(missing_ok=True)

def copy(src,dst):
    tmp=P(dst+'.pending')
    with P(src).open('rb') as inp,tmp.open('xb') as out:
        shutil.copyfileobj(inp,out)
    require(digest(P(src))==digest(tmp))
    if dst=='current.gz':
        os.chown(tmp,os.getuid(),P('vm.lock').stat().st_gid)
        tmp.chmod(0o640)
    tmp.replace(dst)

def service(env, action):
    label='ai.aglit.aglitica.'+env+'.bridge'
    args=['bootout','system/'+label] if action=='stop' else [
        'bootstrap','system','/Library/LaunchDaemons/'+label+'.plist']
    subprocess.run(['/bin/launchctl',*args],check=True,timeout=35)

def snapshot(env):
    # launchctl can return before the guest has unmounted /data.
    import fcntl
    end=time.monotonic()+25
    while True:
        with P('vm.lock').open('rb') as lock:
            try:
                fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError:
                pass
            else:
                if lock.read(7)==b'clean\n':
                    break
        if time.monotonic()>=end:
            raise RuntimeError('No clean shutdown. Leave access closed.')
        time.sleep(.25)
    subprocess.run([sys.executable,'-I',str(P(__file__).with_name('disk.py')),'backup'],check=True)

def offline(env):
    if P('enabled').exists():
        P('draining').touch()
        time.sleep(26)
    close()
    if not P('.offline').exists():
        service(env,'stop')
        P('.offline').touch(exist_ok=False)
    snapshot(env)

def activate(cfg,name,restart):
    meta=json.loads(P(name+'.json').read_text())
    safe(cfg,P(name+'.gz'),meta)
    offline(meta['env'])
    copy(name+'.gz','current.gz')
    write(P('manifest.json'),json.dumps(meta))
    safe(cfg,P('current.gz'),meta)
    service(meta['env'],'start')
    P('.offline').unlink()
    restart(meta)
    P('draining').unlink(missing_ok=True)
    write(P('enabled'),cfg['env']+' '+meta['hash'])

def promote(cfg,name,restart):
    verify_runtime(cfg)
    if name=='daily':
        current=json.loads(P('manifest.json').read_text())
        safe(cfg,P('current.gz'),current)
        require(P('enabled').read_text()==cfg['env']+' '+current['hash'])
        offline(cfg['env'])
        service(cfg['env'],'start')
        P('.offline').unlink()
        restart(current)
        P('draining').unlink(missing_ok=True)
        write(P('enabled'),cfg['env']+' '+current['hash'])
        return
    safe(cfg,P(name+'.gz'),json.loads(P(name+'.json').read_text()))
    if name=='candidate' and P('manifest.json').exists():
        old=json.loads(P('manifest.json').read_text())
        try:
            safe(cfg,P('current.gz'),old)
        except (ValueError,OSError,KeyError):
            close()
        else:
            copy('current.gz','previous.gz')
            write(P('previous.json'),json.dumps(old))
    try:
        activate(cfg,name,restart)
    except Exception:
        close()
        if name!='previous' and not P('.offline').exists() and P('previous.json').exists():
            activate(cfg,'previous',restart)
        raise

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args): return None

def restart(meta):
    env=meta['env']
    for role in ['gateway']:
        subprocess.run(['/bin/launchctl','kickstart','-k','system/ai.aglit.aglitica.'+env+'.'+role],check=True)
    client=build_opener(ProxyHandler({}),NoRedirect())
    for _ in range(15):
        time.sleep(1)
        try:
            with client.open(Request('http://127.0.0.1:%d/health'%ports[env][0],headers={'Host':meta['origin'][8:]}),timeout=2) as response:
                data=json.loads(response.read(4096))
                if data.get('ok') is True and data.get('version')==meta['version']: return
        except (ValueError,OSError): pass
    raise RuntimeError('Health failed')

if __name__=='__main__':
    os.umask(0o077)
    env,action,*args=sys.argv[1:]
    require(env in ports and P.cwd()==P('/Library/Aglitica')/env and os.getuid()==0)
    require(P.cwd().stat().st_uid==0 and not P.cwd().stat().st_mode&0o022)
    if action=='close':
        close()
        sys.exit()
    cfg={}
    try:
        cfg=json.loads(P('trust.json').read_text())
        require(cfg['env']==env and re.fullmatch(r'https://[a-z0-9-]+[.][a-z0-9-]+[.]ts[.]net:'+str(ports[env][1]),cfg['origin']))
        verify_runtime(cfg)
        if action=='prepare':
            root=P(args[0]).resolve(strict=True)
            require(root.is_dir() and json.loads((root/'server/hosted.json').read_text())['origin']==cfg['origin'])
            require(all(not p.is_symlink() and p.stat().st_uid==0 and not p.stat().st_mode & 0o022
                        for p in [root,*root.rglob('*')]))
            require(digest(P('operator/secure/bridge.mjs'))==cfg['runtime']['bridge.mjs'])
            subprocess.run(['/bin/bash',str(P(__file__).with_name('pack.sh')),str(root)],check=True)
            m=manifest(root,cfg,P('candidate.gz'))
            write(P('candidate.json'),json.dumps(m))
            print(m['version'],m['hash'])
        elif action=='daily':
            promote(cfg,'daily',restart)
        elif action in ('activate','rollback'):
            promote(cfg,'candidate' if action=='activate' else 'previous',restart)
        else:
            raise ValueError('Expected prepare, activate, rollback or close')
    except Exception:
        try:
            verify_runtime(cfg)
            safe(cfg,P('current.gz'),json.loads(P('manifest.json').read_text()))
        except Exception:
            close()
        raise
