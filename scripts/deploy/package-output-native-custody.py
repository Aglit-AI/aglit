#!/usr/bin/env python3
"""Seal and retire only original new Mac package components under native custody.

Reader/current/delta policy is supplied by the parent while holding the original
per-output admission lock. No legacy adoption, generic recursive removal, copy
fallback or descendant-closure assertion is provided.
"""
import argparse,ctypes,errno,fcntl,hashlib,json,os,pwd,re,selectors,signal,stat,struct,subprocess,sys,time,uuid
from pathlib import Path,PurePosixPath
sys.dont_write_bytecode=True
LIB=ctypes.CDLL(None,use_errno=True)
STOP=False
DEADLINE=time.monotonic()+840
VOLUME=None
CURRENT_PLAN=None
REQUESTED_COMPONENT=None
def need(ok,message):
    if not ok:raise RuntimeError(message)
require=need


class Attrs(ctypes.Structure):
    _fields_ = [('count', ctypes.c_uint16), ('reserved', ctypes.c_uint16)] + [
        (name, ctypes.c_uint32) for name in ('common', 'volume', 'directory', 'file', 'fork')]

def stamp(s):
    # dev is local to this run only; persistent custody uses the volume UUID.
    return [str(s.st_ino), s.st_size, s.st_mode, s.st_uid, s.st_gid,
            s.st_nlink, s.st_mtime_ns, s.st_ctime_ns, s.st_flags]

def full_hash(fd):
    digest = hashlib.sha512()
    os.lseek(fd, 0, os.SEEK_SET)
    for block in iter(lambda: os.read(fd, 1024 * 1024), b''):
        require(not STOP and time.monotonic() < DEADLINE, 'Sharing stopped; original bytes preserved')
        digest.update(block)
    return digest.hexdigest()

def birth(fd):
    attrs, out = Attrs(5, 0, 0x80000200, 0, 0, 0, 0), ctypes.create_string_buffer(64)
    require(LIB.fgetattrlist(fd, ctypes.byref(attrs), out, 64, 0) == 0,
            'Native creation time unavailable')
    size, common, _, _, _, fork, sec, ns = struct.unpack_from('=I5Iqq', out.raw)
    require(size == 40 and common == 0x80000200 and fork == 0, 'Incomplete creation time')
    return sec, ns

LIB.flistxattr.argtypes=[ctypes.c_int,ctypes.c_void_p,ctypes.c_size_t,ctypes.c_int];LIB.flistxattr.restype=ctypes.c_ssize_t
LIB.fgetxattr.argtypes=[ctypes.c_int,ctypes.c_char_p,ctypes.c_void_p,ctypes.c_size_t,ctypes.c_uint32,ctypes.c_int];LIB.fgetxattr.restype=ctypes.c_ssize_t
LIB.fremovexattr.argtypes=[ctypes.c_int,ctypes.c_char_p,ctypes.c_int];LIB.fremovexattr.restype=ctypes.c_int
LIB.acl_get_fd_np.argtypes=[ctypes.c_int,ctypes.c_int];LIB.acl_get_fd_np.restype=ctypes.c_void_p
LIB.acl_to_text.argtypes=[ctypes.c_void_p,ctypes.POINTER(ctypes.c_ssize_t)];LIB.acl_to_text.restype=ctypes.c_void_p
LIB.acl_free.argtypes=[ctypes.c_void_p];LIB.acl_free.restype=ctypes.c_int
LIB.fcopyfile.argtypes=[ctypes.c_int,ctypes.c_int,ctypes.c_void_p,ctypes.c_uint32];LIB.fcopyfile.restype=ctypes.c_int
def xattr_names(fd):
 count=LIB.flistxattr(fd,None,0,0);assert 0<=count<=65536,'Unbounded native metadata protected'
 if not count:return []
 buf=ctypes.create_string_buffer(count);assert LIB.flistxattr(fd,buf,count,0)==count
 names=sorted(n for n in buf.raw.split(b'\0') if n);assert len(names)<=128
 return names
def metadata_digest(fd):
 rows=[];total=0
 for name in xattr_names(fd):
  size=LIB.fgetxattr(fd,name,None,0,0,0);assert 0<=size<=2*1024**2
  buf=ctypes.create_string_buffer(size);assert LIB.fgetxattr(fd,name,buf,size,0,0)==size
  total+=size;assert total<=4*1024**2
  rows.append([name.hex(),hashlib.sha512(buf.raw).hexdigest(),size])
 ctypes.set_errno(0);acl=LIB.acl_get_fd_np(fd,0x100);error=ctypes.get_errno();assert acl or error==errno.ENOENT
 acl_hash=None
 if acl:
  length=ctypes.c_ssize_t();text=None
  try:
   text=LIB.acl_to_text(acl,ctypes.byref(length));assert text and 0<=length.value<=65536
   acl_hash=hashlib.sha512(ctypes.string_at(text,length.value)).hexdigest()
  finally:
   if text:LIB.acl_free(text)
   LIB.acl_free(acl)
 return {'xattrs':rows,'aclSha512':acl_hash}



class NativeWaitInfo(ctypes.Structure):
    _fields_=[('signo',ctypes.c_int),('error',ctypes.c_int),('code',ctypes.c_int),
              ('pid',ctypes.c_int),('uid',ctypes.c_uint),('status',ctypes.c_int),
              ('address',ctypes.c_void_p),('value',ctypes.c_void_p),
              ('band',ctypes.c_long),('padding',ctypes.c_ulong*7)]

def wait_original_unreaped(pid):
    # Darwin sys/wait.h: P_PID=1, WEXITED=4, WNOHANG=1, WNOWAIT=32.
    # System Python3.9 does not expose os.waitid, so use the native API.
    need(sys.platform=='darwin' and ctypes.sizeof(NativeWaitInfo)==104,
         'Native unreaped child identity unavailable')
    info=NativeWaitInfo();fn=LIB.waitid
    fn.argtypes=[ctypes.c_int,ctypes.c_uint,ctypes.POINTER(NativeWaitInfo),ctypes.c_int]
    fn.restype=ctypes.c_int
    code=fn(1,pid,ctypes.byref(info),4|1|32)
    if code<0 and ctypes.get_errno()==errno.EINTR:return None
    need(code==0 and info.pid in (0,pid),'Original native child close unavailable')
    if not info.pid:return None
    need(info.code in (1,2,3),'Unknown original child terminal state')
    return info.status if info.code==1 else -info.status

def capture(args,timeout,maximum,env=None,pass_fds=(),on_started=None,on_closed=None):
    # Native inventories are exact owned subprocess groups, joined on every path.
    need(isinstance(pass_fds,tuple)and len(pass_fds)<=4 and len(set(pass_fds))==len(pass_fds)
         and all(type(fd)is int and fd>2 for fd in pass_fds),'Exact bounded inherited native descriptors required')
    for fd in pass_fds:os.fstat(fd)
    need((on_started is None or callable(on_started))and(on_closed is None or callable(on_closed)),
         'Exact original native observer callbacks required')
    process=subprocess.Popen(args,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                             env=env,start_new_session=True,pass_fds=pass_fds)
    buffers=[bytearray(),bytearray()];limit=min(DEADLINE,time.monotonic()+timeout)
    selector=selectors.DefaultSelector()
    try:
        if on_started is not None:on_started(process.pid)
        selector.register(process.stdout,selectors.EVENT_READ,0)
        selector.register(process.stderr,selectors.EVENT_READ,1)
        while selector.get_map():
            need(not STOP and time.monotonic()<limit,'Native inventory stopped/timed out')
            for key,_ in selector.select(min(.2,max(0,limit-time.monotonic()))):
                block=os.read(key.fileobj.fileno(),65536)
                if not block:selector.unregister(key.fileobj)
                else:
                    buffers[key.data].extend(block)
                    need(sum(map(len,buffers))<=maximum,'Native inventory byte bound reached')
        # Do not reap the original group leader before cleanup. Its unreaped
        # occurrence reserves that numeric process/group identity while owned
        # children are checked or stopped, even if they closed inherited pipes.
        status=None
        while status is None:
            need(not STOP and time.monotonic()<limit,'Native inventory close timed out')
            status=wait_original_unreaped(process.pid)
            if status is None:time.sleep(.02)
        return subprocess.CompletedProcess(args,status,bytes(buffers[0]),bytes(buffers[1]))
    finally:
        selector.close()
        group_closed=False
        try:
            for attempt in range(32):
                probe=subprocess.run(['/bin/ps','-axo','pid=,pgid=,stat='],
                                     capture_output=True,timeout=5)
                need(probe.returncode==0 and not probe.stderr and len(probe.stdout)<4*1024**2,
                     'Owned native inventory group close unavailable')
                live=[]
                for line in probe.stdout.decode('utf8','strict').splitlines():
                    parts=line.strip().split();need(len(parts)==3,'Incomplete owned group inventory')
                    if int(parts[1])==process.pid and not parts[2].startswith('Z'):
                        live.append(int(parts[0]))
                if not live:group_closed=True;break
                try:os.killpg(process.pid,signal.SIGTERM if attempt<20 else signal.SIGKILL)
                except ProcessLookupError:pass
                time.sleep(.1)
            else:raise RuntimeError('Owned native inventory group remains; component preserved')
        finally:
            # wait() joins exactly this unreaped child; it never signals by a
            # name or adopts a process with a reused PID.
            process.wait(timeout=3)
            process.stdout.close();process.stderr.close()
            if group_closed and on_closed is not None:on_closed(process.pid,process.returncode)



N={'stamp':stamp,'full_hash':full_hash,'birth':birth,'Attrs':Attrs,'LIB':LIB,'capture':capture}
M={'metadata_digest':metadata_digest}


def bound():need(not STOP and time.monotonic()<DEADLINE,'Bounded operation stopped; preserve exact custody')

def stop(*_):
    global STOP
    STOP=True

def sha(raw):return hashlib.sha256(raw).hexdigest()

def encode(value):return (json.dumps(value,sort_keys=True,separators=(',',':'))+'\n').encode()

def stamp(s):return N['stamp'](s)

def same_named(fd,named):
    held=os.fstat(fd);return held.st_dev==named.st_dev and stamp(held)==stamp(named)

def invariant(s):return [str(s.st_ino),s.st_mode,s.st_uid,s.st_gid,s.st_flags]

def wanted_invariant(w):
    a=w['identity'];return [a[0],a[2],a[3],a[4],a[8]]

def birth(fd):return list(N['birth'](fd))

def metadata(fd):return M['metadata_digest'](fd)

def full_hash(fd):bound();return N['full_hash'](fd)

def exists(path):return os.path.lexists(path)

def volume(fd):
    a=N['Attrs'](5,0,0x80000000,0x80040000,0,0,0);buf=ctypes.create_string_buffer(64)
    need(N['LIB'].fgetattrlist(fd,ctypes.byref(a),buf,64,0)==0,'Native volume unavailable')
    need(struct.unpack_from('=I5I',buf.raw)==(40,0x80000000,0x40000,0,0,0),'Incomplete native volume identity')
    return str(uuid.UUID(bytes=buf.raw[24:40]))

def canon(path,private=False):
    path=Path(path);s=path.lstat()
    need(path.is_absolute() and path.resolve()==path and stat.S_ISDIR(s.st_mode) and s.st_uid==os.getuid() and not s.st_flags and not s.st_mode&(0o077 if private else 0o022),'Original canonical owned directory required')
    return s

_UNSAFE_CUSTODY_ROOTS=None

def durable_claim_destination(path):
    """New claims belong to durable original-volume custody, never OS scratch.

    This is admission only. Existing claims are not moved or synthetically closed.
    """
    global _UNSAFE_CUSTODY_ROOTS
    path=Path(path)
    need(path.is_absolute()and '..'not in path.parts,'Absolute native custody destination required')
    if _UNSAFE_CUSTODY_ROOTS is None:
        home=Path(pwd.getpwuid(os.getuid()).pw_dir)
        roots=[Path(p)for p in ['/tmp','/private/tmp','/var/tmp','/private/var/tmp','/Library/Caches','/System/Library/Caches']]
        roots.extend([home/'Library/Caches',home/'.cache',home/'.npm',home/'.ccache',home/'.gradle/caches',home/'Library/pnpm/store',home/'.pnpm-store'])
        # Query the original user's OS policy; environment TMPDIR can have been
        # redirected to an uploader capsule and is not the system-temp authority.
        for name in ['DARWIN_USER_TEMP_DIR','DARWIN_USER_CACHE_DIR']:
            value=None
            try:value=os.confstr('CS_'+name)
            except (ValueError,KeyError,OSError):pass
            if not value:
                result=capture(['/usr/bin/getconf',name],5,4096)
                need(result.returncode==0 and not result.stderr and 0<len(result.stdout)<4096,'Original user temporary/cache roots unavailable')
                value=result.stdout.decode('utf8','strict').strip()
            need(isinstance(value,str)and value.startswith('/')and not any(c in value for c in '\0\r\n'),'Exact original user temporary/cache root required')
            roots.append(Path(value))
        _UNSAFE_CUSTODY_ROOTS=tuple(root.resolve()for root in roots)
    destination=path.resolve()
    need(not any(destination==root or root in destination.parents for root in _UNSAFE_CUSTODY_ROOTS)
         and not any(name in ('Cache','Caches','cache','caches','.cache','.ccache','.npm','.pnpm-store')for name in destination.parts),
         'New native custody must be durable and outside OS temporary/cache roots')
    return destination

def open_dir(path,private=False):
    s=canon(path,private);fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:need(same_named(fd,s),'Directory changed while opening');return fd
    except BaseException:os.close(fd);raise

def sync(path):
    fd=open_dir(path)
    try:os.fsync(fd)
    finally:os.close(fd)

def private_bytes(path,maximum=64*1024**2):
    path=Path(path);s=path.lstat();need(path.resolve()==path and stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and s.st_nlink==1 and not s.st_flags and not s.st_mode&0o077 and 0<s.st_size<=maximum,'Bounded original private evidence required')
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        raw=os.read(fd,maximum+1);need(len(raw)==s.st_size and stamp(os.fstat(fd))==stamp(s)==stamp(path.lstat()),'Private evidence changed');return raw
    finally:os.close(fd)

def write_new(path,value,raw=False):
    if Path(path).name=='intent.json':durable_claim_destination(Path(path).parent)
    bound();data=value if raw else encode(value);need(len(data)<=64*1024**2,'Evidence bound reached');fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    try:
        at=0
        while at<len(data):at+=os.write(fd,data[at:])
        os.fsync(fd)
    finally:os.close(fd)
    sync(Path(path).parent);return sha(data)

def relative(value):
    p=PurePosixPath(value);need(value=='.' or (str(p)==value and not p.is_absolute() and all(v not in ('','.','..') for v in p.parts)),'Exact frozen relative member required');return p

def node_guard(fd,w,kind,full=True,mutable_dir=False):
    s=os.fstat(fd);kind_ok=stat.S_ISDIR(s.st_mode) if kind=='directories' else stat.S_ISREG(s.st_mode) if kind=='files' else stat.S_ISLNK(s.st_mode)
    need(str(s.st_dev)==w['device'],'Nested native device changed; preserve app');need(kind_ok and s.st_uid==os.getuid() and not s.st_flags and (kind=='directories' or s.st_nlink==1),'Unknown/shared/flagged native entry protected')
    need((invariant(s)==wanted_invariant(w) if mutable_dir else stamp(s)==w['identity']) and birth(fd)==w['birth'] and metadata(fd)==w['metadata'],'Frozen native entry identity/birth/metadata changed')
    if kind=='files' and full:need(full_hash(fd)==w['sha512'],'Frozen original app bytes changed')
    need((invariant(os.fstat(fd))==wanted_invariant(w) if mutable_dir else stamp(os.fstat(fd))==w['identity']),'Entry changed while verifying')

def ancestor(root_fd,tree,rel):
    """Hold at most two ancestor FDs; never resolve/follow an app symlink."""
    fd=os.dup(root_fd);current='.'
    try:
        node_guard(fd,tree['directories']['.'],'directories',mutable_dir=True)
        for name in (() if rel=='.' else relative(rel).parts):
            current=name if current=='.' else current+'/'+name;need(current in tree['directories'],'Unknown ancestor protected')
            child=os.open(name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
            try:
                need(same_named(child,os.stat(name,dir_fd=fd,follow_symlinks=False)),'Ancestor path changed');node_guard(child,tree['directories'][current],'directories',mutable_dir=True)
            except BaseException:os.close(child);raise
            os.close(fd);fd=child
        return fd
    except BaseException:os.close(fd);raise

def member_guard(parent,leaf,w,kind,full=True):
    flags=os.O_RDONLY|(getattr(os,'O_SYMLINK',0x200000) if kind=='symlinks' else os.O_NOFOLLOW)
    if kind=='directories':flags|=os.O_DIRECTORY
    fd=os.open(leaf,flags,dir_fd=parent)
    try:
        need(same_named(fd,os.stat(leaf,dir_fd=parent,follow_symlinks=False)),'Frozen entry changed while opening')
        node_guard(fd,w,kind,full)
        if kind=='symlinks':
            text=os.readlink(leaf,dir_fd=parent);need(text==w['linkText'] and hashlib.sha512(os.fsencode(text)).hexdigest()==w['linkSha512'],'Original app symlink text changed')
        return fd
    except BaseException:os.close(fd);raise

def inspect_tree(root,tree,claimed=False,remaining=None,claimed_ids=None):
    root_fd=open_dir(root);found={'directories':set(),'files':set(),'symlinks':set()};private=0
    try:
        need(volume(root_fd)==VOLUME,'Original native app volume changed')
        pending=['.']
        while pending:
            rel=pending.pop();bound();need(rel in tree['directories'],'Unknown original app directory protected');fd=ancestor(root_fd,tree,rel)
            try:
                wanted=tree['directories'][rel]
                own_removal=remaining is not None and any(sub!=rel and (rel=='.' or sub.startswith(rel+'/')) and sub not in remaining[category] for category,members in tree.items() for sub in members)
                node_guard(fd,wanted,'directories',mutable_dir=own_removal or (claimed and rel=='.'))
                if not own_removal and claimed_ids is not None:need(stamp(os.fstat(fd))==claimed_ids[rel],'Unmutated claimed directory identity changed')
                if claimed and rel=='.' and not own_removal and claimed_ids is None:need(stamp(os.fstat(fd))[:7]+stamp(os.fstat(fd))[8:]==wanted['identity'][:7]+wanted['identity'][8:],'Original root metadata changed during claim')
                found['directories'].add(rel)
                for leaf in os.listdir(fd):
                    need('/' not in leaf and leaf not in ('.','..'),'Invalid native member name');sub=leaf if rel=='.' else rel+'/'+leaf;s=os.stat(leaf,dir_fd=fd,follow_symlinks=False)
                    kind='directories' if stat.S_ISDIR(s.st_mode) else 'files' if stat.S_ISREG(s.st_mode) else 'symlinks' if stat.S_ISLNK(s.st_mode) else None
                    need(kind is not None and sub in tree[kind],'Unknown/recreated claimed member protected')
                    if kind=='directories':pending.append(sub)
                    else:
                        f=member_guard(fd,leaf,tree[kind][sub],kind)
                        try:
                            if kind=='files':pass  # Allocation is observational, never immutable custody.
                        finally:os.close(f)
                        found[kind].add(sub)
                    need(sum(len(v) for v in found.values())+len(pending)<=50000,'Original app inventory bound reached')
            finally:os.close(fd)
        expected=remaining if remaining is not None else {k:set(v) for k,v in tree.items()}
        need(found==expected,'Complete original app membership changed')
        ids={}
        for rel in found['directories']:
            fd=ancestor(root_fd,tree,rel)
            try:ids[rel]=stamp(os.fstat(fd))
            finally:os.close(fd)
        return {'members':{k:len(v) for k,v in found.items()},'privateBytes':None,'directoryIdentities':ids}
    finally:os.close(root_fd)

class Journal:
    def __init__(self,capsule):
        self.path=capsule/'journal.jsonl';self.fd=os.open(self.path,os.O_RDWR|os.O_APPEND|os.O_CREAT|os.O_NOFOLLOW,0o600)
        s=os.fstat(self.fd);need(stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_uid==os.getuid() and not s.st_mode&0o077 and not s.st_flags and s.st_size<96*1024**2,'Original bounded private journal required')
        fcntl.flock(self.fd,fcntl.LOCK_EX|fcntl.LOCK_NB);self.originalInvariant=invariant(s);self.originalBirth=birth(self.fd);self.originalMetadata=metadata(self.fd);raw=os.read(self.fd,96*1024**2+1);self.size=len(raw);self.events=[];self.last='0'*64;self.index={}
        need(stamp(os.fstat(self.fd))==stamp(s)==stamp(self.path.lstat()),'Original journal changed while reading')
        need(not raw or raw.endswith(b'\n'),'Interrupted partial journal append preserved; manual custody review required')
        for line in raw.splitlines(keepends=True):
            value=json.loads(line);need(value['sequence']==len(self.events)+1 and value['previousSha256']==self.last,'Original journal chain changed');key=(value['event'],value['index'],value.get('relative'));need(key not in self.index,'Duplicate original journal transition');self.index[key]=value;self.events.append(value);self.last=sha(line)
        need(len(self.events)<=120000,'Journal event bound reached')
    def add(self,event,index,rel=None,**extra):
        bound();need(invariant(os.fstat(self.fd))==self.originalInvariant==invariant(self.path.lstat()) and os.fstat(self.fd).st_nlink==1 and os.fstat(self.fd).st_size==self.size and birth(self.fd)==self.originalBirth and metadata(self.fd)==self.originalMetadata,'Original held journal path/metadata/size changed');value={'sequence':len(self.events)+1,'previousSha256':self.last,'event':event,'index':index,**extra}
        if rel is not None:value['relative']=rel
        key=(event,index,rel);need(key not in self.index,'Duplicate original journal transition');raw=encode(value);need(len(raw)<16384 and len(self.events)<120000,'Journal bound reached');at=0
        while at<len(raw):at+=os.write(self.fd,raw[at:])
        os.fsync(self.fd);need(os.pread(self.fd,len(raw),self.size)==raw and os.fstat(self.fd).st_size==self.size+len(raw) and invariant(os.fstat(self.fd))==self.originalInvariant==invariant(self.path.lstat()),'Durable original journal append changed');self.size+=len(raw);self.events.append(value);self.index[key]=value;self.last=sha(raw);return value
    def get(self,event,index,rel=None):
        return self.index.get((event,index,rel))
    def close(self):os.close(self.fd)

def event_value(kind,w):return {'kind':kind,'identity':w['identity'],'birth':w['birth'],'metadata':w['metadata'],**({'sha512':w['sha512']} if kind=='files' else {'linkSha512':w['linkSha512'],'linkText':w['linkText']} if kind=='symlinks' else {})}

def remaining_tree(row,j,index,root):
    remaining={k:set() for k in row['tree']}
    for kind in ['files','symlinks','directories']:
        members=row['tree'][kind]
        for rel in sorted(members,key=lambda v:(len(relative(v).parts),v),reverse=True):
            w=members[rel]
            intent=j.get('remove-intent',index,rel);done=j.get('remove-complete',index,rel)
            if intent:need(intent.get('original')==event_value(kind,w),'Original member unlink intent changed')
            need(not done or intent is not None,'Completion lacks exact original intent')
            path=root if rel=='.' else root/rel;present=exists(path)
            if done:need(not present,'Completed member path reappeared; preserve custody')
            elif not present:
                need(intent is not None,'Missing original member lacks exact unlink intent')
                if kind=='directories':
                    need(all(j.get('remove-complete',index,sub) for category,entries in row['tree'].items() for sub in entries if sub!=rel and (rel=='.' or sub.startswith(rel+'/'))),'Missing original directory lacks complete child custody')
                j.add('remove-complete',index,rel,settledAbsentAfterOriginalIntent=True)
            else:remaining[kind].add(rel)
    return remaining

def native_rename(source_parent,source_name,target_parent,target_name):
    fn=N['LIB'].renameatx_np;fn.argtypes=[ctypes.c_int,ctypes.c_char_p,ctypes.c_int,ctypes.c_char_p,ctypes.c_uint];fn.restype=ctypes.c_int
    need(fn(source_parent,os.fsencode(source_name),target_parent,os.fsencode(target_name),4)==0,'Exclusive original app rename claim refused');os.fsync(source_parent);os.fsync(target_parent)

def native_closed(paths,held=(),command_pids=()):
    if isinstance(paths,(str,Path)):paths=[str(paths)]
    paths=[str(v)for v in paths];held=tuple(held)+tuple(EXTRA_HELD)
    if command_pids:
        owners={os.getpid(),os.getppid(),int(os.environ.get('AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID','0'))}
        need(len(command_pids)<=3 and all(type(pid)is int and pid>0 and pid in owners for pid in command_pids),'Exact own native command owners required')
    expected={str(fd):(os.fstat(fd).st_dev,os.fstat(fd).st_ino)for fd in held}
    protected={(int(w['device']),int(w['identity'][0]))for row in (CURRENT_PLAN or {}).get('rows',[])for members in row['tree'].values()for w in members.values()}
    for args,timeout,maximum in [(['/bin/ps','-axo','pid=,ppid=,command=','-ww'],10,8*1024**2),(['/usr/bin/sudo','-n','/usr/sbin/lsof','-nP','-FpfnDi'],45,64*1024**2)]:
        bound();r=N['capture'](args,timeout,maximum);need(r.returncode==0 and not r.stderr and len(r.stdout)<maximum,'Complete all-user native reference inventory required');pid=None;record=None
        def finish():
            if record is None:return
            identity=(record.get('device'),record.get('inode'));names=record.get('names',[])
            matched=identity in protected or any(name==p or name.startswith(p+'/')or name.startswith(p+' (deleted)')for name in names for p in paths)
            if matched:
                fd=record['fd'];need(pid==os.getpid() and fd in expected,'Other native inode/path cwd/open/mapped reference protected');s=os.fstat(int(fd));need((s.st_dev,s.st_ino)==expected[fd] and (identity==(s.st_dev,s.st_ino)or None in identity),'Own exact held native reference changed')
        for line in r.stdout.decode('utf8','strict').splitlines():
            if args[0]=='/bin/ps':
                v=line.strip().split(None,2);need(len(v)==3,'Incomplete native argument inventory');need(int(v[0])in command_pids or not any(p in v[2]for p in paths),'Other exact output argument reference protected')
            elif line.startswith('p'):finish();pid=int(line[1:]);record=None
            elif line.startswith('f'):finish();record={'fd':line[1:],'names':[]}
            elif record is not None:
                if line.startswith('D'):record['device']=int(line[1:],16)
                elif line.startswith('i'):record['inode']=int(line[1:])
                elif line.startswith('n'):record['names'].append(line[1:])
        finish()
    for fd,identity in expected.items():s=os.fstat(int(fd));need((s.st_dev,s.st_ino)==identity,'Own held reference identity changed')

def inspect_file(path,w,claimed=False):
    p=Path(path);fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        if claimed:
            s=os.fstat(fd);need(stamp(s)[:7]+stamp(s)[8:]==w['identity'][:7]+w['identity'][8:],'Claimed file identity changed');fresh={**w,'identity':stamp(s)};node_guard(fd,fresh,'files')
        else:node_guard(fd,w,'files')
        need(same_named(fd,p.lstat()),'Original file path changed');return {**w,'identity':stamp(os.fstat(fd))}
    finally:os.close(fd)

def inspect_row(row,path=None,claimed=False):
    p=Path(path or row['path']);parent_guard(row)
    if row['kind']=='directory':v=inspect_tree(p,row['tree'],claimed=claimed);v.pop('directoryIdentities');return v
    w=inspect_file(p,row['tree']['files']['.'],claimed);return {'members':{'files':1},'privateBytes':row['privateBytes'],'claimedFile':w}

def drain_row(capsule,index,row,j,hook=None):
    root=capsule/('payload-'+str(index));tree=row['tree'];kind=row['kind'];category='directories'if kind=='directory'else'files';original=tree[category]['.'];claim=j.get('claim-intent',index);claimed=j.get('claim-complete',index)
    claim_value={'source':row['path'],'claimed':str(root),'original':original,'kind':kind,'volumeUUID':VOLUME}
    if claim:need(claim.get('claim')==claim_value,'Original exact claim custody changed')
    else:
        durable_claim_destination(capsule)
        need(not exists(root),'Unknown private payload protected');authority();parent_guard(row);inspect_row(row);payload_binding(row,Path(row['path']));native_closed(row['path']);j.add('claim-intent',index,claim=claim_value);claim=j.get('claim-intent',index)
        if hook:hook('claim-intent',index,root,None)
    if not exists(root):
        if j.get('remove-intent',index,'.'):
            need(claimed is not None,'Final root unlink lacks original completed claim');remaining_tree(row,j,index,root);return {'path':row['path'],'state':'original-custody-already-retired'}
        durable_claim_destination(capsule)
        need(claimed is None,'Claimed payload missing without original final intent');source=Path(row['path']);authority();parent_guard(row);source_fd=open_dir(source.parent);target_fd=open_dir(capsule,True);held=os.open(source.name,os.O_RDONLY|os.O_NOFOLLOW|(os.O_DIRECTORY if kind=='directory'else 0),dir_fd=source_fd)
        try:
            node_guard(held,original,category);need(same_named(held,os.stat(source.name,dir_fd=source_fd,follow_symlinks=False)) and volume(held)==VOLUME and os.fstat(source_fd).st_dev==os.fstat(target_fd).st_dev,'Original same-volume payload path changed');native_closed(source,[held]);native_rename(source_fd,source.name,target_fd,root.name)
            need(root.lstat().st_dev==os.fstat(held).st_dev and invariant(root.lstat())==invariant(os.fstat(held)) and birth(held)==original['birth'],'Claimed exact original inode/birth changed')
            if hook:hook('claimed',index,root,None)
        finally:os.close(held);os.close(source_fd);os.close(target_fd)
    if kind=='file':
        if not claimed:
            actual=inspect_file(root,original,True);payload_binding(row,root);j.add('claim-complete',index,claimedFile=actual)
        w=j.get('claim-complete',index)['claimedFile'];need({k:v for k,v in w.items()if k!='identity'}=={k:v for k,v in original.items()if k!='identity'} and w['identity'][:7]+w['identity'][8:]==original['identity'][:7]+original['identity'][8:],'Original claimed file record changed');fd=os.open(root,os.O_RDONLY|os.O_NOFOLLOW);cfd=open_dir(capsule,True)
        try:
            node_guard(fd,w,'files');need(same_named(fd,root.lstat()),'Claimed original path changed');authority();native_closed(root,[fd]);value=event_value('files',original);old=j.get('remove-intent',index,'.')
            if old:need(old['original']==value,'Original exact file unlink intent changed')
            else:j.add('remove-intent',index,'.',original=value)
            if hook:hook('before-unlink',index,root,'.')
            node_guard(fd,w,'files');need(same_named(fd,os.stat(root.name,dir_fd=cfd,follow_symlinks=False)),'Original file path changed after final full hash');os.unlink(root.name,dir_fd=cfd);os.fsync(cfd);need(os.fstat(fd).st_nlink==0,'Exact held original inode unlink unconfirmed')
            if hook:hook('after-unlink',index,root,'.')
            j.add('remove-complete',index,'.')
        finally:os.close(fd);os.close(cfd)
        return {'path':row['path'],'state':'exact-original-file-retired'}
    root_fd=open_dir(root)
    try:
        node_guard(root_fd,original,'directories',mutable_dir=True);need(volume(root_fd)==VOLUME,'Claimed native volume changed')
        if not claimed:
            post=inspect_tree(root,tree,claimed=True);payload_binding(row,root);name='claim-'+str(index)+'-directories.json';raw=encode(post['directoryIdentities'])
            if exists(capsule/name):need(private_bytes(capsule/name)==raw,'Interrupted original claim directory custody changed')
            else:write_new(capsule/name,raw,True)
            j.add('claim-complete',index,directoryIdentitiesSha256=sha(raw))
        raw=private_bytes(capsule/('claim-'+str(index)+'-directories.json'));need(sha(raw)==j.get('claim-complete',index)['directoryIdentitiesSha256'],'Original completed claim custody changed');claimed_ids=json.loads(raw)
        authority();native_closed(root,[root_fd]);remaining=remaining_tree(row,j,index,root);inspect_tree(root,tree,claimed=True,remaining=remaining,claimed_ids=claimed_ids);n=0
        for category in ['files','symlinks']:
            for rel in sorted(remaining[category]):
                bound();w=tree[category][rel];p=relative(rel);parent=ancestor(root_fd,tree,str(p.parent))
                try:
                    held=member_guard(parent,p.name,w,category)
                    try:
                        if n%48==0:bound();lease_guard()  # Private atomic custody; full authority/native closure at row checkpoints.
                        value=event_value(category,w);old=j.get('remove-intent',index,rel)
                        if old:need(old['original']==value,'Original member unlink intent changed')
                        else:j.add('remove-intent',index,rel,original=value)
                        if hook:hook('before-unlink',index,root,rel)
                        node_guard(held,w,category);need(same_named(held,os.stat(p.name,dir_fd=parent,follow_symlinks=False)),'Held original member changed after final full hash');os.unlink(p.name,dir_fd=parent);os.fsync(parent);need(os.fstat(held).st_nlink==0,'Exact held member unlink unconfirmed')
                        if hook:hook('after-unlink',index,root,rel)
                        j.add('remove-complete',index,rel,heldDevice=str(os.fstat(held).st_dev),heldInode=str(os.fstat(held).st_ino),heldBirth=birth(held),heldNlink=os.fstat(held).st_nlink);n+=1
                    finally:os.close(held)
                finally:os.close(parent)
        authority();native_closed(root,[root_fd]);remaining=remaining_tree(row,j,index,root);inspect_tree(root,tree,claimed=True,remaining=remaining,claimed_ids=claimed_ids)
        for rel in sorted(remaining['directories'],key=lambda v:(len(relative(v).parts),v),reverse=True):
            bound();w=tree['directories'][rel];held=ancestor(root_fd,tree,rel);parent=open_dir(capsule,True)if rel=='.'else ancestor(root_fd,tree,str(relative(rel).parent));leaf=root.name if rel=='.'else relative(rel).name
            try:
                node_guard(held,w,'directories',mutable_dir=True);need(os.listdir(held)==[],'Unknown claimed directory member protected');old=j.get('remove-intent',index,rel)
                if old:need(old['original']==event_value('directories',w),'Original directory intent changed')
                else:j.add('remove-intent',index,rel,original=event_value('directories',w))
                node_guard(held,w,'directories',mutable_dir=True)
                need(os.stat(leaf,dir_fd=parent,follow_symlinks=False).st_dev==os.fstat(held).st_dev and invariant(os.stat(leaf,dir_fd=parent,follow_symlinks=False))==invariant(os.fstat(held)),'Original empty directory path changed');os.rmdir(leaf,dir_fd=parent);os.fsync(parent)
                if hook:hook('after-rmdir',index,root,rel)
                j.add('remove-complete',index,rel,heldDevice=str(os.fstat(held).st_dev),heldInode=str(os.fstat(held).st_ino),heldBirth=birth(held),heldNlink=os.fstat(held).st_nlink,removedDirectoryEntry=True)
            finally:os.close(held);os.close(parent)
    finally:os.close(root_fd)
    need(not exists(root),'Claimed payload remains');parent_guard(row);return {'path':row['path'],'state':'exact-original-tree-retired'}

class BsdInfo(ctypes.Structure):
    _fields_ = [(name, ctypes.c_uint32) for name in (
        'flags', 'status', 'xstatus', 'pid', 'parent', 'uid', 'gid', 'ruid',
        'rgid', 'saved_uid', 'saved_gid', 'reserved')]
    _fields_ += [('comm', ctypes.c_char * 16), ('name', ctypes.c_char * 32)]
    _fields_ += [(name, ctypes.c_uint32) for name in ('files', 'group', 'job_count', 'tty_device', 'tty_group')]
    _fields_ += [('nice', ctypes.c_int32), ('start_seconds', ctypes.c_uint64), ('start_microseconds', ctypes.c_uint64)]

def occurrence(pid):
    if sys.platform != 'darwin' or not 0 < pid <= 2147483647:
        raise ValueError('Native original process required')
    value = BsdInfo()
    native = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True).proc_pidinfo
    native.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]
    native.restype = ctypes.c_int
    if (ctypes.sizeof(value) != 136 or native(pid, 3, 0, ctypes.byref(value), ctypes.sizeof(value)) != ctypes.sizeof(value)
            or value.pid != pid or value.uid != os.getuid() or value.start_seconds == 0
            or value.start_microseconds >= 1000000):
        raise ValueError('Original native process occurrence unavailable')
    return {'pid': value.pid, 'ppid': value.parent, 'pgid': value.group, 'uid': value.uid,
            'startSeconds': str(value.start_seconds), 'startMicroseconds': str(value.start_microseconds)}

# Native custody is deliberately separate from reader/delta policy. The caller
# owns the output admission lock and sends a fresh one-use commit only after its
# complete typed reference/use policy passes. This helper never adopts legacy output.
UUID_RE = re.compile(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}')
HEX_RE = re.compile(r'[a-f0-9]{64}')
NATIVE_TREE_CUSTODY_ABI = 'aglit-native-output-tree-custody-v1'
ORIGINAL_LEASE_BINDING = None
ORIGINAL_LEASE_OCCURRENCE = None
ORIGINAL_MAINTENANCE = None
ORIGINAL_LEASE_DIRECTORY = None
CONTEXT = None
ADMISSION = None
EXTRA_HELD = []


def strict(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            need(key not in result, 'Duplicate custody key protected')
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=pairs)


def held_record(path, maximum=64 * 1024**2):
    raw = private_bytes(path, maximum)
    return raw, strict(raw)


def lease_record(path):
    # The supported heavy wrapper atomically rewrites owner.json with its
    # ordinary0644 mode. It is owned control data, not private audit evidence.
    # Keep the private0600 guard for all package/custody/reader records.
    global ORIGINAL_LEASE_DIRECTORY
    path = Path(path)
    parent = open_dir(path.parent)
    try:
        identity = {'invariant': invariant(os.fstat(parent)), 'birth': birth(parent),
                    'metadata': metadata(parent), 'volume': volume(parent)}
        need(identity['volume'] == VOLUME, 'Original global lease volume changed')
        if ORIGINAL_LEASE_DIRECTORY is None:
            ORIGINAL_LEASE_DIRECTORY = identity
        need(identity == ORIGINAL_LEASE_DIRECTORY, 'Original global lease directory changed')
        named = os.stat(path.name, dir_fd=parent, follow_symlinks=False)
        need(stat.S_ISREG(named.st_mode) and named.st_uid == os.getuid()
             and named.st_nlink == 1 and not named.st_flags and not named.st_mode & 0o022
             and 0 < named.st_size <= 65536, 'Original owned lease control required')
        fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=parent)
        try:
            need(same_named(fd, named), 'Lease changed while opening')
            raw = os.read(fd, 65537)
            need(len(raw) == named.st_size and same_named(fd, os.stat(path.name, dir_fd=parent, follow_symlinks=False))
                 and stamp(os.fstat(fd)) == stamp(named), 'Original lease changed while reading')
            return raw, strict(raw)
        finally:
            os.close(fd)
    finally:
        os.close(parent)


def directory_identity(path):
    fd = open_dir(path)
    try:
        s = os.fstat(fd)
        sec, ns = birth(fd)
        return [str(s.st_ino), str(s.st_mode), str(s.st_uid), str(s.st_gid),
                str(sec * 1_000_000_000 + ns)]
    finally:
        os.close(fd)


def native_context(capsule, allocation_sha):
    need(sys.platform == 'darwin' and not sys.flags.optimize and os.getuid() == os.geteuid(),
         'Unoptimized native Mac custody required')
    canon(capsule, True)
    need(UUID_RE.fullmatch(capsule.name) and HEX_RE.fullmatch(allocation_sha),
         'Original package capsule/allocation required')
    allocation_raw, allocation = held_record(capsule / 'allocation.json', 65536)
    original_raw, original = held_record(capsule / 'original-operation.json', 65536)
    current_raw, current = held_record(capsule / 'operation.json', 65536)
    created_raw, created = held_record(capsule / 'allocated.json', 65536)
    need(sha(allocation_raw) == allocation_sha
         and allocation.get('kind') == 'aglit-normal-package-output-allocation-v1'
         and allocation.get('version') in (1, 2) and allocation.get('id') == capsule.name
         and allocation.get('capsule') == str(capsule)
         and allocation.get('packageName') in ('desktop-app', 'host-app')
         and allocation.get('platform') == 'mac'
         and capsule.parent.name == '.package-operations-' + allocation['packageName'],
         'Only original new Mac package allocations admit custody')
    home = Path(allocation['home'])
    need(home == Path.home() and capsule.parent.parent == home / '.aglit-ai/pipelines/release-artifacts',
         'Original package evidence home changed')
    need(original.get('kind') == 'aglit-native-package-build-operation-v1'
         and original.get('version') == 1 and original.get('outputLifecycleVersion') == 1
         and original.get('state') == 'building' and original.get('id') == capsule.name
         and original.get('allocationSha256') == allocation_sha
         and original.get('platform') == 'mac'
         and original.get('packageName') == allocation['packageName']
         and original.get('sourceRoot') == allocation.get('sourceRoot')
         and original.get('plannedOutputs') == allocation.get('outputs')
         and re.fullmatch(r'[a-f0-9]{40}', original.get('source', '')),
         'Original package producer differs')
    need(current.get('kind') == original['kind'] and current.get('version') == 1
         and current.get('outputLifecycleVersion') == 1
         and current.get('platform') == original['platform']
         and current.get('packageName') == original['packageName']
         and current.get('plannedOutputs') == original['plannedOutputs']
         and current.get('id') == original['id'] and current.get('source') == original['source']
         and current.get('sourceRoot') == original['sourceRoot']
         and current.get('allocationSha256') == allocation_sha
         and current.get('state') in ('built', 'build-attention')
         and isinstance(current.get('finishedAt'), str),
         'Original package producer is unfinished or changed')
    artifact = Path(allocation['artifactRoot'])
    payload = Path(allocation['payloadRoot'])
    need(UUID_RE.fullmatch(allocation.get('outputSuffix', ''))
         and Path(allocation['parent']) == artifact / 'native-packages'
         and payload == artifact / 'native-packages' / (('github-build-' + allocation['outputSuffix']) if allocation['version'] == 1 else allocation['packageName'] + '-mac-' + ('arm64' if os.uname().machine == 'arm64' else 'x64'))
         and allocation['outputs'] == {
             'workspace': str(capsule / 'build-logs') if allocation['version'] == 1 else str(artifact / 'workspaces' / (allocation['packageName'] + '-mac-' + ('arm64' if os.uname().machine == 'arm64' else 'x64'))),
             'outputDirectory': str(payload / 'artifacts'),
             'customerOutput': str(payload / 'customer') if allocation['packageName'] == 'host-app' else None,
             'controllerOutput': str(payload / 'controller') if allocation['packageName'] == 'host-app' else None},
         'Exact reserved component roots required')
    canon(artifact, True)
    canon(payload, True)
    need(directory_identity(artifact) == allocation['artifactRootIdentity']
         and created.get('kind') == 'aglit-normal-package-output-created-v1'
         and created.get('id') == capsule.name
         and created.get('payloadIdentity') == directory_identity(payload)
         and created.get('device') == allocation.get('device'),
         'Original allocated native root changed')
    owner_raw, owner = held_record(payload / 'allocation-owner.json', 65536)
    need(owner == {'kind': 'aglit-normal-package-output-owner-v1', 'id': capsule.name,
                   'capsule': str(capsule), 'allocationSha256': allocation_sha},
         'Original payload owner differs')
    hardware = N['capture'](['/usr/sbin/ioreg', '-rd1', '-c', 'IOPlatformExpertDevice'], 10, 1048576)
    need(hardware.returncode == 0 and not hardware.stderr, 'Native hardware binding unavailable')
    match = re.search(rb'"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"', hardware.stdout)
    binding = allocation['device']
    need(match and match[1].decode().upper() == binding.get('hardwareUuid')
         and binding.get('uid') == os.getuid(), 'Original package device changed')
    a_fd, c_fd = open_dir(artifact, True), open_dir(capsule, True)
    try:
        need(volume(a_fd) == volume(c_fd) == binding.get('volumeUuid'),
             'Original same-volume package custody required')
        run_device = str(os.fstat(a_fd).st_dev)
    finally:
        os.close(a_fd)
        os.close(c_fd)
    execution_raw, execution = held_record(capsule / 'native-execution/root.json', 65536)
    need(execution.get('kind') == 'aglit-package-native-execution-v1'
         and execution.get('operationId') == capsule.name
         and execution.get('reservationSha256') == sha(original_raw)
         and execution.get('source') == original['source']
         and execution.get('state') == 'closed'
         and execution.get('nativeRecordedProcessGroupsClosedVerified') is True
         and execution.get('nativeDescendantClosureVerified') is False,
         'Original package native execution is unclosed')
    need(UUID_RE.fullmatch(execution.get('nonce', ''))
         and valid_occurrence(execution.get('owner'))
         and valid_occurrence(execution.get('child'))
         and valid_child_close(execution.get('childClose'))
         and execution['childClose']['pid'] == execution['child']['pid'],
         'Original package wrapper close differs')
    groups = capsule / 'native-execution/groups'
    canon(groups, True)
    names = sorted(os.listdir(groups))
    need(0 < len(names) <= 1024 and all(UUID_RE.fullmatch(n) for n in names),
         'Complete original group admission inventory required')
    ps = N['capture'](['/bin/ps', '-axo', 'pid=,pgid=,uid=,comm='], 10, 4 * 1024**2)
    need(ps.returncode == 0 and not ps.stderr, 'Fresh native package groups unavailable')
    group_ids = set()
    for line in ps.stdout.decode().splitlines():
        parts = line.strip().split(None, 3)
        need(len(parts) == 4, 'Incomplete native group census')
        group_ids.add(int(parts[1]))
    group_proof = []
    for name in names:
        d = groups / name
        canon(d, True)
        need(set(os.listdir(d)) == {'admission.json', 'group.json', 'terminal.json'},
             'Pending or unknown group admission protected')
        ar, admission = held_record(d / 'admission.json', 65536)
        gr, group = held_record(d / 'group.json', 65536)
        tr, terminal = held_record(d / 'terminal.json', 65536)
        need(admission.get('kind') == 'aglit-package-native-group-admission-v1'
             and admission.get('operationId') == capsule.name and admission.get('id') == name
             and admission.get('executionNonce') == execution.get('nonce')
             and admission.get('role') in ('heavy', 'finite')
             and valid_occurrence(admission.get('parent'))
             and group.get('kind') == 'aglit-package-native-group-v1'
             and group.get('role') == admission['role']
             and group.get('admissionSha256') == sha(ar)
             and group.get('executionNonce') == execution.get('nonce')
             and group.get('operationId') == capsule.name and group.get('id') == name
             and terminal.get('kind') == 'aglit-package-native-group-terminal-v1'
             and terminal.get('groupSha256') == sha(gr)
             and terminal.get('executionNonce') == execution.get('nonce')
             and terminal.get('operationId') == capsule.name and terminal.get('id') == name
             and terminal.get('guardian') == group.get('guardian')
             and terminal.get('nativeGroupOtherMembersAbsent') is True
             and terminal.get('nativeDescendantClosureVerified') is False
             and valid_occurrence(group.get('guardian'))
             and group['guardian']['pid'] == group['guardian']['pgid']
             and valid_child_close(terminal.get('childClose'))
             and group['guardian'].get('pgid') not in group_ids,
             'Original package group is pending, changed or reused')
        group_proof.append({'id': name, 'admissionSha256': sha(ar), 'groupSha256': sha(gr),
                            'terminalSha256': sha(tr)})
    need(sorted(os.listdir(groups)) == names, 'Package group admission changed during inspection')
    recorded = [{'id': row['id'], 'closed': True,
                 'groupSha256': row['groupSha256'], 'terminalSha256': row['terminalSha256']}
                for row in group_proof]
    need(execution.get('recordedGroups') == recorded
         and execution.get('recordedGroupsSha256') == sha(json.dumps(recorded, separators=(',', ':')).encode()),
         'Original wrapper complete group projection differs')
    return {'capsule': str(capsule), 'allocation': allocation, 'allocationSha256': allocation_sha,
            'originalOperationSha256': sha(original_raw), 'terminalOperationSha256': sha(current_raw),
            'createdSha256': sha(created_raw), 'ownerSha256': sha(owner_raw),
            'executionSha256': sha(execution_raw), 'groups': group_proof,
            'volumeUuid': binding['volumeUuid'], 'runDevice': run_device}


def stable_context(value):
    return {key: entry for key, entry in value.items() if key != 'runDevice'}


def valid_occurrence(value):
    return (isinstance(value, dict)
            and set(value) == {'pid', 'ppid', 'pgid', 'uid', 'startSeconds', 'startMicroseconds'}
            and all(type(value[key]) is int and value[key] > 0 for key in ('pid', 'pgid'))
            and type(value['ppid']) is int and value['ppid'] >= 0
            and value['uid'] == os.getuid()
            and isinstance(value['startSeconds'], str)
            and re.fullmatch(r'[1-9]\d{0,19}', value['startSeconds']) is not None
            and isinstance(value['startMicroseconds'], str)
            and re.fullmatch(r'\d{1,6}', value['startMicroseconds']) is not None
            and int(value['startMicroseconds']) < 1000000)


def valid_child_close(value):
    return (isinstance(value, dict) and value.get('kind') == 'native-child-close'
            and type(value.get('pid')) is int and value['pid'] > 0
            and (type(value.get('exitCode')) is int or isinstance(value.get('signal'), str)))


def original_argv(pid):
    # Darwin KERN_PROCARGS2 includes an argc-prefixed argument list. Parse only
    # those arguments; the remaining environment area is never interpreted,
    # returned, logged or persisted.
    before = occurrence(pid)
    mib = (ctypes.c_int * 3)(1, 49, pid)
    length = ctypes.c_size_t()
    fn = LIB.sysctl
    fn.argtypes = [ctypes.POINTER(ctypes.c_int), ctypes.c_uint, ctypes.c_void_p,
                   ctypes.POINTER(ctypes.c_size_t), ctypes.c_void_p, ctypes.c_size_t]
    fn.restype = ctypes.c_int
    need(fn(mib, 3, None, ctypes.byref(length), None, 0) == 0
         and 4 < length.value <= 2 * 1024**2, 'Original native arguments unavailable')
    buffer = ctypes.create_string_buffer(length.value)
    need(fn(mib, 3, buffer, ctypes.byref(length), None, 0) == 0,
         'Original native arguments changed')
    raw = buffer.raw[:length.value]
    argc = struct.unpack_from('=i', raw)[0]
    need(0 < argc <= 4096, 'Bounded original native arguments required')
    at = raw.find(b'\0', 4)
    need(at >= 4, 'Native executable boundary unavailable')
    while at < len(raw) and raw[at] == 0:
        at += 1
    args = []
    for _ in range(argc):
        end = raw.find(b'\0', at)
        need(end >= at, 'Incomplete native argument vector')
        args.append(raw[at:end].decode('utf8', 'strict'))
        at = end + 1
    # Deliberately do not inspect raw[at:], which may contain environment data.
    after = occurrence(pid)
    need(all(before[key] == after[key] for key in
             ('pid', 'pgid', 'uid', 'startSeconds', 'startMicroseconds')),
         'Original native argument occurrence changed')
    return args, before


def original_source(path):
    path = Path(path)
    need(path.is_absolute() and path.resolve() == path, 'Canonical maintenance source required')
    named = path.lstat()
    need(stat.S_ISREG(named.st_mode) and named.st_uid == os.getuid()
         and named.st_nlink == 1 and not named.st_flags and not named.st_mode & 0o022
         and 0 < named.st_size <= 2 * 1024**2, 'Original owned maintenance source required')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        need(same_named(fd, named), 'Maintenance source changed while opening')
        raw = os.read(fd, 2 * 1024**2 + 1)
        result = {'path': str(path), 'identity': stamp(named), 'birth': birth(fd),
                  'metadata': metadata(fd), 'sha256': sha(raw)}
        need(len(raw) == named.st_size and same_named(fd, path.lstat())
             and stamp(os.fstat(fd)) == stamp(named), 'Original maintenance source changed')
        return result
    finally:
        os.close(fd)


def maintenance_trigger(candidate, capsule, allocation_sha):
    # The normal collector visits older candidates from one genuine original
    # terminal invocation. Its trigger is not the candidate being retired.
    path = Path(capsule)
    need(path.is_absolute() and path.parent == Path(candidate['capsule']).parent
         and UUID_RE.fullmatch(path.name) and HEX_RE.fullmatch(allocation_sha),
         'Original same-pool maintenance trigger required')
    trigger = native_context(path, allocation_sha)
    a, b = candidate['allocation'], trigger['allocation']
    required = ('home', 'packageName', 'platform', 'artifactRoot', 'artifactRootIdentity', 'device')
    for allocation in (a, b):
        need(all(key in allocation and allocation[key] is not None for key in required)
             and allocation['platform'] == 'mac'
             and allocation['packageName'] in ('desktop-app', 'host-app')
             and isinstance(allocation['artifactRootIdentity'], list)
             and len(allocation['artifactRootIdentity']) == 5
             and all(isinstance(value, str) and value.isdigit() for value in allocation['artifactRootIdentity'])
             and isinstance(allocation['device'], dict)
             and set(allocation['device']) == {'volumeUuid', 'hardwareUuid', 'uid'},
             'Original maintenance trigger root/device schema differs')
    need(all(a[key] == b[key] for key in required)
         and candidate['volumeUuid'] == trigger['volumeUuid']
         and candidate['runDevice'] == trigger['runDevice'],
         'Original maintenance trigger root/device differs')
    return stable_context(trigger)


def maintenance_ancestor(owner):
    global ORIGINAL_MAINTENANCE
    sibling = Path(__file__).resolve().parent
    wrapper = sibling / 'with-heavy-deploy-lease.js'
    collector = sibling / 'package-output-retention.cjs'
    expected_source = original_source(wrapper)
    collector_source = original_source(collector)
    candidate, seen, selected = os.getppid(), set(), None
    while True:
        need(candidate > 1 and candidate not in seen, 'Original maintenance ancestor unavailable')
        seen.add(candidate)
        args, native = original_argv(candidate)
        if len(args) in (14, 18) and args[1] == str(wrapper):
            need(Path(args[0]).is_absolute() and Path(args[0]).name == 'node'
                 and args[2:9] == ['--label', 'package-output-retention', '--wait-ms', '0',
                                    '--disk-mode', 'maintenance', '--']
                 and args[9] == args[0] and args[10:12] == [str(collector), '--inside'],
                 'Exact nonallocating package maintenance command required')
            if len(args) == 18:
                need(args[14] == '--operation' and UUID_RE.fullmatch(args[15])
                     and args[16:] == ['--component', 'expanded-app']
                     and Path(CONTEXT['capsule']).name == args[15]
                     and REQUESTED_COMPONENT in (None, sha(b'artifacts/mac-arm64')),
                     'Exact original expanded-app maintenance selection required')
            trigger = maintenance_trigger(CONTEXT, args[12], args[13])
            start_ns = int(native['startSeconds']) * 1_000_000_000 + int(native['startMicroseconds']) * 1000
            need(expected_source['identity'][7] <= start_ns
                 and collector_source['identity'][7] <= start_ns,
                 'Maintenance source changed after its original process began')
            selected = {'native': {key: native[key] for key in
                         ('pid', 'pgid', 'uid', 'startSeconds', 'startMicroseconds')},
                        'wrapperSource': expected_source, 'collectorSource': collector_source,
                        'argvSha256': sha(encode(args)), 'originalTrigger': trigger}
            break
        if candidate == owner:
            break
        candidate = native['ppid']
    need(selected is not None, 'Original source-bound nonallocating package maintenance required')
    if ORIGINAL_MAINTENANCE is None:
        ORIGINAL_MAINTENANCE = selected
    need(selected == ORIGINAL_MAINTENANCE, 'Original package maintenance occurrence/source changed')


def lease_guard():
    global ORIGINAL_LEASE_BINDING, ORIGINAL_LEASE_OCCURRENCE
    c = CONTEXT
    home = Path(c['allocation']['home'])
    lock = home / '.aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease/owner.json'
    _, v = lease_record(lock)
    need(set(v) == {'pid', 'label', 'family', 'hostname', 'cwd', 'startedAt', 'heartbeatAt'},
         'Unknown original heavy lease schema')
    owner = int(os.environ.get('AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID', '0'))
    need(owner > 1 and v['pid'] == owner and v['family'] == 'build',
         'Original heavy maintenance lease required')
    result = N['capture'](['/bin/ps', '-axo', 'pid=,ppid=,command=', '-ww'], 10, 8 * 1024**2)
    need(result.returncode == 0 and not result.stderr, 'Original lease ancestry unavailable')
    rows = {}
    for line in result.stdout.decode().splitlines():
        pid, parent, command = line.strip().split(None, 2)
        rows[int(pid)] = (int(parent), command)
    pid, seen = os.getppid(), set()
    while pid != owner:
        need(pid > 0 and pid not in seen and pid in rows, 'Original lease ancestor changed')
        seen.add(pid)
        pid = rows[pid][0]
    need(owner in rows, 'Original admitted global lease owner unavailable')
    owner_args, owner_native = original_argv(owner)
    need(len(owner_args) >= 3 and Path(owner_args[1]).name == 'with-heavy-deploy-lease.js',
         'Original global heavy wrapper required')
    occurrence_binding = {key: owner_native[key] for key in
                          ('pid', 'pgid', 'uid', 'startSeconds', 'startMicroseconds')}
    if ORIGINAL_LEASE_OCCURRENCE is None:
        ORIGINAL_LEASE_OCCURRENCE = occurrence_binding
    need(occurrence_binding == ORIGINAL_LEASE_OCCURRENCE,
         'Original global heavy owner occurrence changed')
    maintenance_ancestor(owner)
    binding = {k: v[k] for k in sorted(set(v) - {'heartbeatAt'})}
    if ORIGINAL_LEASE_BINDING is None:
        ORIGINAL_LEASE_BINDING = binding
    need(binding == ORIGINAL_LEASE_BINDING, 'Immutable original heavy lease changed')
    admission_guard()
    return binding


def fresh_context():
    value = native_context(Path(CONTEXT['capsule']), CONTEXT['allocationSha256'])
    need(stable_context(value) == stable_context(CONTEXT), 'Original package custody changed')
    need(value['runDevice'] == CONTEXT['runDevice'], 'Native device changed within this run')
    admission_guard()
    return value


def admission_guard():
    global ADMISSION
    capsule = Path(CONTEXT['capsule'])
    directory = capsule / '.output-admission-lock'
    raw, value = held_record(directory / 'owner.json', 65536)
    need(set(value) == {'kind', 'version', 'id', 'capsule', 'owner', 'createdAt'}
         and value['kind'] == 'aglit-normal-package-admission-lock-v1'
         and value['version'] == 1 and value['id'] == capsule.name
         and value['capsule'] == str(capsule) and isinstance(value['owner'], dict),
         'Original per-output admission lock required')
    owner = value['owner']
    need(set(owner) == {'pid', 'ppid', 'pgid', 'uid', 'startSeconds', 'startMicroseconds'},
         'Original native admission owner required')
    actual = occurrence(owner['pid'])
    need(all(actual[k] == owner[k] for k in ('pid', 'pgid', 'uid', 'startSeconds', 'startMicroseconds')),
         'Original per-output admission owner changed')
    ancestor, seen = os.getppid(), set()
    while ancestor != owner['pid']:
        need(ancestor > 0 and ancestor not in seen, 'Native admission owner is not an ancestor')
        seen.add(ancestor)
        ancestor = occurrence(ancestor)['ppid']
    if ADMISSION is None:
        fd = open_dir(directory, True)
        ADMISSION = {'fd': fd, 'raw': raw, 'identity': stamp(os.fstat(fd)),
                     'birth': birth(fd), 'metadata': metadata(fd)}
    need(raw == ADMISSION['raw']
         and stamp(os.fstat(ADMISSION['fd'])) == ADMISSION['identity'] == stamp(directory.lstat())
         and birth(ADMISSION['fd']) == ADMISSION['birth']
         and metadata(ADMISSION['fd']) == ADMISSION['metadata'],
         'Original held output admission lock changed')


def authority(force=False):
    # Reference/current/delta policy belongs to the caller's held admission lock.
    # A commit token never substitutes for these native original-custody checks.
    bound()
    fresh_context()
    return {'lease': lease_guard(), 'readerPolicy': 'caller-held-output-lock-and-one-use-commit'}


def parent_guard(row):
    fd = open_dir(Path(row['path']).parent)
    try:
        w = row['parent']
        need(str(os.fstat(fd).st_dev) == w['device'] and volume(fd) == VOLUME
             and invariant(os.fstat(fd)) == wanted_invariant(w)
             and birth(fd) == w['birth'] and metadata(fd) == w['metadata'],
             'Original component parent changed')
    finally:
        os.close(fd)


def payload_binding(row, path):
    # The immutable allocation and sealed full tree, rather than a guessed file
    # extension or an unsigned build-info file, establish component ownership.
    need(row['id'] == sha(row['role'].encode())
         and (row['path'] == str(path) or Path(path).name == 'payload-1'),
         'Original exact component binding changed')


def commit_frame(expected):
    selector = selectors.DefaultSelector()
    data, end = bytearray(), min(DEADLINE, time.monotonic() + 120)
    try:
        selector.register(sys.stdin.buffer, selectors.EVENT_READ)
        while b'\n' not in data:
            bound()
            need(time.monotonic() < end, 'Fresh caller commit timed out; component preserved')
            if selector.select(min(.2, max(0, end - time.monotonic()))):
                chunk = os.read(sys.stdin.fileno(), 4096)
                need(chunk, 'Caller closed without fresh commit; component preserved')
                data.extend(chunk)
                need(len(data) <= 4096, 'Bounded one-use caller commit required')
        need(data.endswith(b'\n') and data.count(b'\n') == 1
             and strict(data) == expected, 'Exact one-use component commit required')
    finally:
        selector.close()


def capture_node(fd, kind):
    bound()
    before = os.fstat(fd)
    need(before.st_uid == os.getuid() and not before.st_flags and not before.st_mode & 0o022
         and (kind == 'directories' or before.st_nlink == 1),
         'Unknown shared, flagged or writable component member protected')
    value = {'device': str(before.st_dev), 'identity': stamp(before),
             'birth': birth(fd), 'metadata': metadata(fd)}
    if kind == 'files':
        value['sha512'] = full_hash(fd)
    need(str(os.fstat(fd).st_dev) == value['device']
         and stamp(os.fstat(fd)) == value['identity']
         and birth(fd) == value['birth'] and metadata(fd) == value['metadata'],
         'Original component changed during capture')
    return value


def capture_row(path, role):
    path = Path(path)
    need(role in ('customer', 'controller') or role.startswith('artifacts/'),
         'Only exact reserved package components may be sealed')
    parent_fd = open_dir(path.parent)
    root_fd = None
    tree = {'directories': {}, 'files': {}, 'symlinks': {}}
    logical = 0
    try:
        parent = capture_node(parent_fd, 'directories')
        s = os.stat(path.name, dir_fd=parent_fd, follow_symlinks=False)
        kind = 'directory' if stat.S_ISDIR(s.st_mode) else 'file' if stat.S_ISREG(s.st_mode) else None
        need(kind is not None, 'Unknown direct component type protected')
        root_fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW
                          | (os.O_DIRECTORY if kind == 'directory' else 0), dir_fd=parent_fd)
        need(same_named(root_fd, s) and volume(root_fd) == VOLUME,
             'Original same-volume component changed')
        if kind == 'file':
            tree['files']['.'] = capture_node(root_fd, 'files')
            logical = os.fstat(root_fd).st_size
            need(logical <= 32 * 1024**3, 'Component byte bound reached')
        else:
            def walk(fd, rel):
                nonlocal logical
                bound()
                need(sum(len(v) for v in tree.values()) < 50000, 'Component member bound reached')
                original = capture_node(fd, 'directories')
                tree['directories'][rel] = original
                names = sorted(os.listdir(fd))
                for name in names:
                    name.encode('utf-8', 'strict')
                    need(name not in ('.', '..') and '/' not in name, 'Unknown member name protected')
                    member = name if rel == '.' else rel + '/' + name
                    s = os.stat(name, dir_fd=fd, follow_symlinks=False)
                    category = ('directories' if stat.S_ISDIR(s.st_mode) else 'files'
                                if stat.S_ISREG(s.st_mode) else 'symlinks' if stat.S_ISLNK(s.st_mode) else None)
                    need(category and str(s.st_dev) == CONTEXT['runDevice'],
                         'Unknown or nested-volume component member protected')
                    child = os.open(name, os.O_RDONLY
                                    | (getattr(os, 'O_SYMLINK', 0x200000)
                                       if category == 'symlinks' else os.O_NOFOLLOW)
                                    | (os.O_DIRECTORY if category == 'directories' else 0), dir_fd=fd)
                    try:
                        need(same_named(child, s), 'Member changed while opening')
                        if category == 'directories':
                            walk(child, member)
                        else:
                            value = capture_node(child, category)
                            if category == 'symlinks':
                                value['linkText'] = os.readlink(name, dir_fd=fd)
                                value['linkSha512'] = hashlib.sha512(os.fsencode(value['linkText'])).hexdigest()
                            else:
                                logical += s.st_size
                            tree[category][member] = value
                            need(same_named(child, os.stat(name, dir_fd=fd, follow_symlinks=False)),
                                 'Captured member path changed')
                    finally:
                        os.close(child)
                    need(logical <= 32 * 1024**3 and sum(len(v) for v in tree.values()) <= 50000,
                         'Component byte/member bound reached')
                need(sorted(os.listdir(fd)) == names
                     and capture_node(fd, 'directories') == original,
                     'Directory changed during original component capture')
            walk(root_fd, '.')
        need(same_named(root_fd, os.stat(path.name, dir_fd=parent_fd, follow_symlinks=False))
             and capture_node(parent_fd, 'directories') == parent,
             'Original component namespace changed during seal')
        return {'id': sha(role.encode()), 'role': role, 'path': str(path), 'kind': kind,
                'parent': parent, 'tree': tree, 'logicalBytes': logical,
                'privateBytes': None}
    finally:
        if root_fd is not None:
            os.close(root_fd)
        os.close(parent_fd)


def sealed_rows():
    global CURRENT_PLAN
    allocation = CONTEXT['allocation']
    payload = Path(allocation['payloadRoot'])
    need(set(os.listdir(payload)) <= {'allocation-owner.json', 'artifacts', 'customer', 'controller'},
         'Unknown top-level output content protected')
    paths = []
    artifact = payload / 'artifacts'
    if os.path.lexists(artifact):
        canon(artifact)
        names = sorted(os.listdir(artifact))
        need(len(names) <= 64, 'Bounded direct artifacts required')
        for name in names:
            name.encode('utf-8', 'strict')
            need(name not in ('.', '..') and '/' not in name, 'Unknown direct artifact name')
            paths.append((artifact / name, 'artifacts/' + name))
    if allocation['packageName'] == 'host-app':
        for name in ('customer', 'controller'):
            if os.path.lexists(payload / name):
                paths.append((payload / name, name))
    need(0 < len(paths) <= 66, 'No complete original package components to seal')
    result = [capture_row(path, role) for path, role in paths]
    CURRENT_PLAN = {'rows': result}
    need(sum(row['logicalBytes'] for row in result) <= 64 * 1024**3,
         'Bounded original package pool required')
    for row in result:
        inspect_row(row)
        native_closed(row['path'])
    return result


def project_device(row, device):
    # The persistent volume UUID/native inode/full birth carries identity across
    # reboot. st_dev is freshly rebound only after that volume check, then remains
    # invariant for the whole current native operation.
    value = json.loads(json.dumps(row))
    value['parent']['device'] = device
    for members in value['tree'].values():
        for member in members.values():
            member['device'] = device
    return value


def validate_row(row):
    allocation = CONTEXT['allocation']
    payload = Path(allocation['payloadRoot'])
    role = row.get('role')
    need(isinstance(role, str) and row.get('id') == sha(role.encode())
         and row.get('kind') in ('directory', 'file'), 'Original sealed component identity required')
    if role.startswith('artifacts/'):
        name = role[len('artifacts/'):]
        need(name and name not in ('.', '..') and Path(name).name == name,
             'Exact direct artifact component required')
        expected = payload / 'artifacts' / name
    else:
        need(allocation['packageName'] == 'host-app' and role in ('customer', 'controller'),
             'Exact reserved Host component required')
        expected = payload / role
    need(row.get('path') == str(expected) and set(row['tree']) == {'files', 'directories', 'symlinks'}
         and sum(len(v) for v in row['tree'].values()) <= 50000,
         'Sealed component escaped original allocation')
    for members in row['tree'].values():
        for name in members:
            relative(name)
    need('.' in row['tree']['directories' if row['kind'] == 'directory' else 'files'],
         'Original component root witness required')



# An original archive verifier may add this OS checksum-cache attribute after
# sealing. Preserve the original witness and bind the one allowed drift to an
# immutable per-component receipt; every later guard uses its exact snapshot.
DMG_CHECKSUM_CACHE = b'com.apple.diskimages.recentcksum'.hex()

def checksum_cache_projection(row, identity, observed_metadata):
    need(row['kind'] == 'file'
         and re.fullmatch(r'artifacts/Aglit\.Customer-[0-9]+\.[0-9]+\.[0-9]+-mac-arm64\.dmg', row['role'])
         and set(row['tree']['files']) == {'.'} and not row['tree']['directories']
         and not row['tree']['symlinks'], 'Only exact original Host archive DMGs admit checksum cache drift')
    original = row['tree']['files']['.']
    previous = original['identity']
    need(isinstance(identity, list) and len(identity) == 9
         and all(type(a) is type(b) for a, b in zip(identity, previous))
         and identity[:7] + identity[8:] == previous[:7] + previous[8:]
         and type(identity[7]) is int and identity[7] >= previous[7],
         'DMG drift changed more than original ctime')
    old = original['metadata']
    need(isinstance(observed_metadata, dict) and set(observed_metadata) == {'xattrs', 'aclSha512'}
         and observed_metadata['aclSha512'] == old['aclSha512']
         and isinstance(observed_metadata['xattrs'], list), 'DMG original ACL or metadata shape changed')
    before, after = old['xattrs'], observed_metadata['xattrs']
    added = [v for v in after if v not in before]
    need(not any(v[0] == DMG_CHECKSUM_CACHE for v in before)
         and len(after) == len(before) + 1 and len(added) == 1
         and after == sorted(before + added)
         and isinstance(added[0], list) and len(added[0]) == 3
         and added[0][0] == DMG_CHECKSUM_CACHE
         and isinstance(added[0][1], str) and re.fullmatch(r'[a-f0-9]{128}', added[0][1])
         and type(added[0][2]) is int and 0 < added[0][2] <= 4096,
         'Only the added native DMG checksum-cache attribute is admitted')
    value = json.loads(json.dumps(row))
    value['tree']['files']['.']['identity'] = identity
    value['tree']['files']['.']['metadata'] = observed_metadata
    return value


def admit_checksum_cache(row, retirement, witness_sha, allocation_sha):
    receipt_path = retirement / 'dmg-checksum-cache.json'
    if not exists(receipt_path):
        # Never infer a new admission from an already claimed payload or adopt a
        # different artifact family. Interrupted claims retain their own journal.
        if CONTEXT['allocation']['packageName'] != 'host-app' or row['kind'] != 'file' or not row['role'].endswith('.dmg'):
            return row, None
        if exists(retirement / 'payload-1') or not exists(Path(row['path'])):
            return row, None
        original = row['tree']['files']['.']
        fd = os.open(row['path'], os.O_RDONLY | os.O_NOFOLLOW)
        try:
            identity, observed_metadata = stamp(os.fstat(fd)), metadata(fd)
            if identity == original['identity'] and observed_metadata == original['metadata']:
                return row, None
            effective = project_device(checksum_cache_projection(row, identity, observed_metadata), CONTEXT['runDevice'])
            node_guard(fd, effective['tree']['files']['.'], 'files')  # Includes ORIGINAL full SHA-512.
            need(same_named(fd, Path(row['path']).lstat()) and volume(fd) == VOLUME,
                 'Original DMG changed during checksum-cache admission')
            authority()
            node_guard(fd, effective['tree']['files']['.'], 'files')
            write_new(receipt_path, {'kind': 'aglit-original-host-dmg-checksum-cache-v1', 'version': 1,
                      'allocationSha256': allocation_sha, 'witnessSha256': witness_sha,
                      'originalRowSha256': sha(encode(row)), 'identity': identity, 'metadata': observed_metadata})
        finally:
            os.close(fd)
    raw, admitted = held_record(receipt_path, 65536)
    need(CONTEXT['allocation']['packageName'] == 'host-app'
         and set(admitted) == {'kind', 'version', 'allocationSha256', 'witnessSha256', 'originalRowSha256', 'identity', 'metadata'}
         and admitted['kind'] == 'aglit-original-host-dmg-checksum-cache-v1'
         and type(admitted['version']) is int and admitted['version'] == 1
         and admitted['allocationSha256'] == allocation_sha and admitted['witnessSha256'] == witness_sha
         and admitted['originalRowSha256'] == sha(encode(row)), 'Original DMG checksum-cache receipt changed')
    return checksum_cache_projection(row, admitted['identity'], admitted['metadata']), (receipt_path, raw)


def summary(witness, digest):
    return {'state': 'sealed', 'kind': witness['kind'], 'witnessSha256': digest,
            'witness': str(Path(CONTEXT['capsule']) / 'native-output-custody.json'),
            'components': [{key: row[key] for key in ('id', 'role', 'path', 'kind')}
                           for row in witness['components']],
            'historicalDescendantClosureVerified': False}


def main():
    global CONTEXT, VOLUME, CURRENT_PLAN, DEADLINE, REQUESTED_COMPONENT
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--capsule', type=Path, required=True)
    parser.add_argument('--allocation-sha256', required=True)
    parser.add_argument('--component')
    parser.add_argument('action', choices=['seal', 'retire'])
    args = parser.parse_args()
    REQUESTED_COMPONENT = args.component
    DEADLINE = time.monotonic() + 840
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    CONTEXT = native_context(args.capsule, args.allocation_sha256)
    VOLUME = CONTEXT['volumeUuid']
    admission_guard()
    witness_path = args.capsule / 'native-output-custody.json'
    if args.action == 'seal' and not os.path.lexists(witness_path):
        CURRENT_PLAN = {'rows': []}
        rows = sealed_rows()
        fresh_context()
        witness = {'kind': 'aglit-normal-package-native-custody-v1', 'version': 1,
                   'context': stable_context(CONTEXT), 'components': rows,
                   'sealedAt': time.time(), 'helperSha256': sha(Path(__file__).read_bytes()),
                   'historicalDescendantClosureVerified': False}
        write_new(witness_path, witness)
    raw, witness = held_record(witness_path)
    need(witness.get('kind') == 'aglit-normal-package-native-custody-v1'
         and witness.get('version') == 1 and witness.get('context') == stable_context(CONTEXT)
         and witness.get('historicalDescendantClosureVerified') is False
         and isinstance(witness.get('components'), list) and 0 < len(witness['components']) <= 66,
         'Original sealed witness changed')
    for row in witness['components']:
        validate_row(row)
    digest = sha(raw)
    if args.action == 'seal':
        emit(summary(witness, digest))
        return
    need(args.component and HEX_RE.fullmatch(args.component), 'Exact sealed component required')
    matches = [row for row in witness['components'] if row['id'] == args.component]
    need(len(matches) == 1, 'Unambiguous original component required')
    row = project_device(matches[0], CONTEXT['runDevice'])
    CURRENT_PLAN = {'rows': [row]}
    authority()
    retirement_parent = args.capsule / 'native-output-retirement'
    if not os.path.lexists(retirement_parent):
        durable_claim_destination(retirement_parent)
        retirement_parent.mkdir(mode=0o700)
        sync(args.capsule)
    canon(retirement_parent, True)
    retirement = retirement_parent / args.component
    if not os.path.lexists(retirement):
        durable_claim_destination(retirement)
        retirement.mkdir(mode=0o700)
        sync(retirement_parent)
        write_new(retirement / 'intent.json', {'kind': 'aglit-normal-package-component-retirement-v1',
                  'componentId': args.component, 'witnessSha256': digest,
                  'allocationSha256': args.allocation_sha256, 'originalRowSha256': sha(encode(matches[0])),
                  'volumeUuid': VOLUME, 'createdAt': time.time()})
    canon(retirement, True)
    _, intent = held_record(retirement / 'intent.json', 65536)
    need(intent.get('kind') == 'aglit-normal-package-component-retirement-v1'
         and intent.get('componentId') == args.component and intent.get('witnessSha256') == digest
         and intent.get('allocationSha256') == args.allocation_sha256
         and intent.get('originalRowSha256') == sha(encode(matches[0]))
         and intent.get('volumeUuid') == VOLUME, 'Exact original retirement intent changed')
    # The persistent admission binds the ORIGINAL sealed row, not a run-local device number.
    admitted_row, checksum_receipt = admit_checksum_cache(matches[0], retirement, digest, args.allocation_sha256)
    row = project_device(admitted_row, CONTEXT['runDevice'])
    CURRENT_PLAN = {'rows': [row]}
    if os.path.lexists(retirement / 'complete.json'):
        _, complete = held_record(retirement / 'complete.json')
        completed_journal = Journal(retirement)
        try:
            need(complete.get('state') == 'retired'
                 and complete.get('componentId') == args.component
                 and complete.get('witnessSha256') == digest
                 and complete.get('allocationSha256') == args.allocation_sha256
                 and complete.get('historicalDescendantClosureVerified') is False
                 and complete.get('retirement') == str(retirement)
                 and complete.get('journalEvents') == len(completed_journal.events)
                 and complete.get('lastJournalLineSha256') == completed_journal.last
                 and complete.get('journalSha256') == sha(private_bytes(retirement / 'journal.jsonl', 96 * 1024**2))
                 and completed_journal.get('claim-intent', 1) is not None
                 and completed_journal.get('claim-complete', 1) is not None
                 and not os.path.lexists(retirement / 'payload-1'),
                 'Original completion journal/custody changed')
            for kind, entries in row['tree'].items():
                for name, member in entries.items():
                    original_intent = completed_journal.get('remove-intent', 1, name)
                    need(original_intent is not None
                         and original_intent.get('original') == event_value(kind, member)
                         and completed_journal.get('remove-complete', 1, name) is not None,
                         'Original complete member custody changed')
        finally:
            completed_journal.close()
        emit(complete)
        return
    journal = Journal(retirement)
    ready_fd = None
    try:
        claimed = retirement / 'payload-1'
        if journal.get('claim-complete', 1) is not None or os.path.lexists(claimed):
            # Original selected names are never consulted after a completed claim.
            if os.path.lexists(claimed):
                ready_fd = os.open(claimed, os.O_RDONLY | os.O_NOFOLLOW
                                   | (os.O_DIRECTORY if row['kind'] == 'directory' else 0))
        else:
            inspect_row(row)
            ready_fd = os.open(row['path'], os.O_RDONLY | os.O_NOFOLLOW
                               | (os.O_DIRECTORY if row['kind'] == 'directory' else 0))
            root = row['tree']['directories' if row['kind'] == 'directory' else 'files']['.']
            node_guard(ready_fd, root, 'directories' if row['kind'] == 'directory' else 'files')
        if ready_fd is not None:
            EXTRA_HELD.append(ready_fd)
            native_closed([row['path'], claimed], [ready_fd])
        token = str(uuid.uuid4())
        emit({'state': 'ready', 'componentId': args.component, 'witnessSha256': digest,
              'commitToken': token, 'historicalDescendantClosureVerified': False,
              'readerPolicy': 'caller-held-output-lock-and-one-use-commit'})
        commit_frame({'componentId': args.component, 'witnessSha256': digest, 'commitToken': token})
        authority()
        need(private_bytes(witness_path) == raw, 'Original sealed witness changed before claim')
        if checksum_receipt is not None:
            need(private_bytes(checksum_receipt[0], 65536) == checksum_receipt[1],
                 'Original DMG checksum-cache admission changed before claim')
            if ready_fd is not None:
                selected = claimed if exists(claimed) else Path(row['path'])
                inspect_file(selected, row['tree']['files']['.'], claimed=selected == claimed)
                need(same_named(ready_fd, selected.lstat()), 'Held original DMG changed after caller commit')
        before = os.statvfs(Path(row['path']).parent)
        result = drain_row(retirement, 1, row, journal)
        authority()
        after = os.statvfs(Path(row['path']).parent)
        complete = {'state': 'retired', 'componentId': args.component, 'witnessSha256': digest,
                    'allocationSha256': args.allocation_sha256, 'at': time.time(),
                    'retirement': str(retirement), 'result': result,
                    'freeBeforeBytes': before.f_bavail * before.f_frsize,
                    'freeAfterBytes': after.f_bavail * after.f_frsize,
                    'journalEvents': len(journal.events), 'lastJournalLineSha256': journal.last,
                    'journalSha256': sha(private_bytes(retirement / 'journal.jsonl', 96 * 1024**2)),
                    'historicalDescendantClosureVerified': False}
        write_new(retirement / 'complete.json', complete)
        emit(complete)
    finally:
        if ready_fd is not None:
            EXTRA_HELD.remove(ready_fd)
            os.close(ready_fd)
        journal.close()


def emit(value):
    print(json.dumps(value, sort_keys=True), flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        emit({'state': 'attention', 'error': str(error),
              'historicalDescendantClosureVerified': False})
        raise SystemExit(1)
    finally:
        if ADMISSION is not None:
            os.close(ADMISSION['fd'])

