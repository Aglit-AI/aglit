/** Fixed public vendor ZIP admission, before native ditto extracts into fresh private staging. */
export const customerMacVendorZipInspection = String.raw`
import hashlib,json,os,pathlib,stat,sys,unicodedata,zipfile
archive,destination,expected=sys.argv[1:]
def fail(): raise ValueError('Reviewed private vendor ZIP required')
before=os.lstat(archive)
if not stat.S_ISREG(before.st_mode) or before.st_uid!=os.getuid() or before.st_nlink!=1 or not 0<before.st_size<=2*1024**3: fail()
root=pathlib.Path(destination)
if root.is_symlink() or not root.is_dir() or root.resolve()!=root or os.stat(root).st_uid!=os.getuid() or os.stat(root).st_mode&0o077 or any(root.iterdir()): fail()
fd=os.open(archive,os.O_RDONLY|os.O_NOFOLLOW)
with os.fdopen(fd,'rb') as source:
 held=os.fstat(source.fileno())
 if (held.st_dev,held.st_ino,held.st_size)!=(before.st_dev,before.st_ino,before.st_size): fail()
 digest=hashlib.sha256()
 for block in iter(lambda:source.read(1024*1024),b''): digest.update(block)
 if digest.hexdigest()!=expected: fail()
 source.seek(0)
 with zipfile.ZipFile(source) as package:
  members=package.infolist();seen={};total=0;links=[];app=None
  if not 0<len(members)<=20000: fail()
  for member in members:
   name=member.filename.rstrip('/') if member.is_dir() else member.filename
   parts=name.split('/');kind=stat.S_IFMT(member.external_attr>>16)
   if not name or len(name)>2048 or name!=unicodedata.normalize('NFC',name) or any(ord(c)<32 or ord(c)==127 or c in '\\:' for c in name) or any(p in ('','.','..') or p.endswith(('.', ' ')) for p in parts): fail()
   if parts[0] not in ('Codex.app','ChatGPT.app') or (app is not None and app!=parts[0]): fail()
   app=parts[0];key=name.casefold()
   if key in seen or member.flag_bits&1 or member.compress_type not in (zipfile.ZIP_STORED,zipfile.ZIP_DEFLATED) or member.external_attr>>16&0o6000: fail()
   if kind not in (stat.S_IFDIR,stat.S_IFREG,stat.S_IFLNK) or member.is_dir()!=(kind==stat.S_IFDIR): fail()
   if member.file_size>2*1024**3 or member.compress_size>held.st_size: fail()
   total+=member.file_size
   if total>4*1024**3: fail()
   seen[key]=kind
   if kind==stat.S_IFLNK:
    if not 0<member.file_size<=2048: fail()
    target=package.read(member).decode('utf-8','strict')
    if not target or target.startswith('/') or any(ord(c)<32 or ord(c)==127 or c in '\\:' for c in target): fail()
    resolved=os.path.normpath(os.path.join(os.path.dirname(name),target))
    if not resolved.startswith(app+'/'): fail()
    links.append(name)
  for name in seen:
   parent=os.path.dirname(name)
   while parent:
    if parent in seen and seen[parent]!=stat.S_IFDIR: fail()
    parent=os.path.dirname(parent)
 after=os.fstat(source.fileno());named=os.lstat(archive)
 if (after.st_size,after.st_mtime_ns,after.st_ctime_ns)!=(held.st_size,held.st_mtime_ns,held.st_ctime_ns) or (named.st_dev,named.st_ino)!=(held.st_dev,held.st_ino): fail()
print(json.dumps({'app':app,'entries':len(members),'expandedBytes':total,'links':links},separators=(',',':')))
`;
