// Command project-smb serves one project for one authenticated session.
// The parent supplies credentials and evaluates the project's current ignore policy.
package main

import (
 "bufio"
 "bytes"

 "encoding/json"
 "errors"
 "fmt"
 "io"
 "io/fs"

 "log"
 "net"
 "os"
 "path"
 "path/filepath"
 "strconv"
 "strings"
 "sync"
 "syscall"
 "time"
 "unsafe"

 filesystem "github.com/go-filesystems/interface"
 smb "github.com/go-filesystems/smb"

 "golang.org/x/sys/unix"
)

type project struct {
 root *os.Root
 directory string
 mu sync.Mutex
 replies <-chan []bool
 output *json.Encoder
 // seen holds the version of each file this session last read or wrote.
 // A write over a file that changed since then would replace another
 // writer's edits with stale content, so it is refused instead.
 seenMu sync.Mutex
 seen map[string]version
}
type handle struct { host *project; file *os.File; name string; writeMu sync.Mutex }
type version struct { ino uint64; size int64; mtime int64 }

func versionOf(info fs.FileInfo) version {
 return version{uint64(info.Sys().(*syscall.Stat_t).Ino), info.Size(), info.ModTime().UnixNano()}
}
// remember records the file's current version as known to this session.
func (p *project) remember(name string, f *os.File) {
 info, err := f.Stat(); if err != nil || info.IsDir() { return }
 p.seenMu.Lock(); p.seen[name] = versionOf(info); p.seenMu.Unlock()
}
// fresh refuses a write when another writer changed the file after this session read it.
func (p *project) fresh(name string, f *os.File) error {
 info, err := f.Stat(); if err != nil { return err }
 if info.IsDir() { return nil }
 p.seenMu.Lock(); defer p.seenMu.Unlock()
 known, ok := p.seen[name]
 if !ok || known == versionOf(info) { return nil }
 log.Printf("project SMB: refused stale write to %q: changed by another writer since this session read it", name)
 return writeConflict("file changed since read")
}

// The SMB adapter maps this marker to STATUS_FILE_LOCK_CONFLICT. Never
// retry a stale edit here: only the client can merge a newly read version.
type writeConflict string
func (e writeConflict) Error() string { return string(e) }
func (writeConflict) SMBWriteConflict() {}

// Each peer runs a separate host. Lock the actual objects, not a directory
// shared by otherwise unrelated saves. An absent destination is protected by
// RENAME_EXCL. Drop the first lock before waiting on a competing rename.
func lockObjects(first, second *os.File) (func(), error) {
 if second != nil {
  a,err:=first.Stat();if err!=nil{return nil,err}
  b,err:=second.Stat();if err!=nil{return nil,err}
  if os.SameFile(a,b){second=nil}
 }
 deadline:=time.Now().Add(2*time.Second)
 delay:=time.Millisecond
 for {
  err:=unix.Flock(int(first.Fd()),unix.LOCK_EX|unix.LOCK_NB)
  if err==nil {
   if second!=nil {err=unix.Flock(int(second.Fd()),unix.LOCK_EX|unix.LOCK_NB)}
   if err==nil {
    return func(){
     if second!=nil {unix.Flock(int(second.Fd()),unix.LOCK_UN)}
     unix.Flock(int(first.Fd()),unix.LOCK_UN)
    },nil
   }
   unix.Flock(int(first.Fd()),unix.LOCK_UN)
  }
  if err!=unix.EWOULDBLOCK && err!=unix.EINTR{return nil,err}
  if time.Now().After(deadline){return nil,writeConflict("project file busy")}
  time.Sleep(delay)
  if delay<16*time.Millisecond {delay*=2}
 }
}

// flock is shared by requests using the same open descriptor. Serialize
// those locally too, and verify the path still names the locked object.
func (h *handle) beginWrite() (func(),error) {
 h.writeMu.Lock()
 release,err:=lockObjects(h.file,nil)
 if err!=nil{h.writeMu.Unlock();return nil,err}
 unlock:=func(){release();h.writeMu.Unlock()}
 info,err:=h.file.Stat()
 if err==nil {
  var current fs.FileInfo
  current,err=h.host.root.Stat(h.name)
  if errors.Is(err,fs.ErrNotExist)||(err==nil&&!os.SameFile(info,current)){
   err=writeConflict("project file replaced while open")
  }
 }
 if err==nil {err=h.host.fresh(h.name,h.file)}
 if err!=nil {unlock();return nil,err}
 return unlock,nil
}

func (p *project) policy(names []string) ([]bool,error) {
 p.mu.Lock(); defer p.mu.Unlock()
 if err:=p.output.Encode(names);err!=nil{return nil,err}
 result,ok:=<-p.replies
 if !ok{return nil,fs.ErrClosed}
 if len(result)!=len(names){return nil,fs.ErrPermission}
 return result,nil
}
func clean(name string)(string,error){
 name=strings.TrimPrefix(name,"/")
 if name=="" {return ".",nil}
 if !fs.ValidPath(name)||strings.ContainsAny(name,":\x00") {return "",fs.ErrPermission}
 return name,nil
}
func (p *project) allow(name string,dir bool,write bool)error{
 if name=="."{if write{return fs.ErrPermission};return nil}
 if write && (strings.EqualFold(name,".aglitignore") || strings.EqualFold(name,".aglit-config")) {return fs.ErrPermission}
 if dir{name+="/"}
 res,err:=p.policy([]string{name});if err!=nil{return err};if !res[0]{return fs.ErrPermission};return nil
}
// Darwin resolves case variants, Unicode normalization and symlinks. Check the
// kernel's name for the opened object before exposing contents or truncating it.
func (p *project) actual(f *os.File)(string,fs.FileInfo,error){
 var buf [unix.PathMax]byte
 _,_,errno:=syscall.Syscall(syscall.SYS_FCNTL,f.Fd(),unix.F_GETPATH,uintptr(unsafe.Pointer(&buf[0])))
 if errno!=0{return "",nil,errno}
 i:=bytes.IndexByte(buf[:],0);if i<0{return "",nil,fs.ErrPermission}
 relative,err:=filepath.Rel(p.directory,string(buf[:i]));if err!=nil||!fs.ValidPath(relative){return "",nil,fs.ErrPermission}
 info,err:=f.Stat();if err!=nil{return "",nil,err}
 if !info.IsDir()&&(!info.Mode().IsRegular()||info.Sys().(*syscall.Stat_t).Nlink!=1){return "",nil,fs.ErrPermission}
 return relative,info,nil
}
func(h *handle)check(write bool)(fs.FileInfo,error){
 actual,info,err:=h.host.actual(h.file);if err!=nil{return nil,err}
 if err=h.host.allow(h.name,info.IsDir(),write);err!=nil{return nil,err}
 if actual!=h.name{err=h.host.allow(actual,info.IsDir(),write)}
 return info,err
}
func(p *project)parent(name string)(*os.File,string,error){
 parent,leaf:=path.Split(name);parent=strings.TrimSuffix(parent,"/");if parent==""{parent="."}
 f,err:=p.root.OpenFile(parent,os.O_RDONLY|unix.O_DIRECTORY,0);if err!=nil{return nil,"",err}
 actual,_,err:=p.actual(f)
 if err==nil{err=p.allow(parent,true,false)}
 if err==nil{err=p.allow(actual,true,false)}
 if err!=nil{f.Close();return nil,"",err}
 // Creation through a directory alias must obey the destination's policy too.
 if actual!=parent{f.Close();return nil,"",fs.ErrPermission}
 return f,leaf,nil
}
func(p *project)open(raw string, writable bool) (*handle,error) {
 name,err:=clean(raw);if err!=nil{return nil,err}
 flags:=os.O_RDONLY|unix.O_NONBLOCK;if writable{flags=os.O_RDWR|unix.O_NONBLOCK}
 f,err:=p.root.OpenFile(name,flags,0)
 if err!=nil{return nil,err}
 h:=&handle{host:p,file:f,name:name}
 if _,err=h.check(writable);err!=nil{f.Close();return nil,err}
 return h,nil
}
func(p *project)Stat(raw string)(filesystem.Stat,error){
 h,err:=p.open(raw,false);if err!=nil{return nil,err};defer h.file.Close()
 info,err:=h.file.Stat();if err!=nil{return nil,err}
 st:=info.Sys().(*syscall.Stat_t)
 return filesystem.NewStat(st.Mode,uint64(info.Size()),st.Ino),nil
}
var _ filesystem.TimesReader = (*project)(nil)

func (p *project) Times(raw string) (filesystem.FileTimes, error) {
    var times filesystem.FileTimes
    entry, err := p.open(raw, false)
    if err != nil {
        return times, err
    }
    defer entry.file.Close()

    // The interface reports metadata for the directory entry itself, including links.
    info, err := p.root.Lstat(entry.name)
    if err != nil {
        return times, err
    }
    stat := info.Sys().(*syscall.Stat_t)
    return fileTimes(unix.Timespec(stat.Atimespec), unix.Timespec(stat.Mtimespec), unix.Timespec(stat.Ctimespec), unix.Timespec(stat.Birthtimespec)), nil
}
func fileTimes(atime, mtime, ctime, btime unix.Timespec) filesystem.FileTimes {
    timestamp := func(value unix.Timespec) filesystem.Timestamp {
        return filesystem.NewTimestamp(time.Unix(value.Sec, value.Nsec), time.Nanosecond)
    }
    return filesystem.FileTimes{Atime: timestamp(atime), Mtime: timestamp(mtime), Ctime: timestamp(ctime), Btime: timestamp(btime)}
}

// ListEntries reports the entries of one folder whose names match, with their metadata.
// The SMB library asks for one name at a time as often as for a whole folder, and it used to
// open every file twice, with a policy question each time, before it looked at the names: one
// lookup among 1,129 files took 2,280 questions. Match first, then check and stat only matches.
func(p *project)ListEntries(raw string,match func(string)bool,add func(string,filesystem.Stat,filesystem.FileTimes))error{
 h,err:=p.open(raw,false);if err!=nil{return err};defer h.file.Close()
 actual,_,err:=p.actual(h.file);if err!=nil||actual!=h.name{return fs.ErrPermission}
 // Names only: ReadDir on a folder opened through os.Root also stats every entry.
 var names []string
 for {
  batch,err:=h.file.Readdirnames(256)
  for _,name:=range batch{if match(name){names=append(names,name)}}
  if err==io.EOF{break};if err!=nil{return err}
 }
 for len(names)>0 {
  batch:=names[:min(256,len(names))];names=names[len(batch):]
  paths:=make([]string,0,len(batch));found:=make([]listed,0,len(batch))
  for _,name:=range batch{
   e:=listed{name:name}
   // Through the folder that was already checked, and never through a link.
   if unix.Fstatat(int(h.file.Fd()),name,&e.st,unix.AT_SYMLINK_NOFOLLOW)!=nil{continue}
   full:=path.Join(actual,name);if e.st.Mode&unix.S_IFMT==unix.S_IFDIR{full+="/"}
   paths=append(paths,full);found=append(found,e)
  }
  if len(found)==0{continue}
  allowed,err:=p.policy(paths);if err!=nil{return err}
  for i,e:=range found{
   if !allowed[i]{continue}
   st,times,err:=p.entry(h.file,actual,e);if err!=nil{continue}
   add(e.name,st,times)
  }
 }
 return nil
}
type listed struct{name string;st unix.Stat_t}
// entry hides what a direct open would refuse: special files, extra hard links and files
// this user cannot read.
func(p *project)entry(dir *os.File,parent string,e listed)(filesystem.Stat,filesystem.FileTimes,error){
 st:=e.st;kind:=st.Mode&unix.S_IFMT
 // A link is opened so the object it names is checked. It keeps its own times.
 if kind==unix.S_IFLNK{
  name:=path.Join(parent,e.name)
  target,err:=p.Stat(name);if err!=nil{return nil,filesystem.FileTimes{},err}
  times,err:=p.Times(name);return target,times,err
 }
 if kind!=unix.S_IFDIR&&(kind!=unix.S_IFREG||st.Nlink!=1){return nil,filesystem.FileTimes{},fs.ErrPermission}
 if err:=unix.Faccessat(int(dir.Fd()),e.name,unix.R_OK,unix.AT_EACCESS);err!=nil{return nil,filesystem.FileTimes{},err}
 return filesystem.NewStat(st.Mode,uint64(st.Size),st.Ino),fileTimes(st.Atim,st.Mtim,st.Ctim,st.Btim),nil
}
func(p *project)ListDir(raw string)([]filesystem.DirEntry,error){
 var result []filesystem.DirEntry
 err:=p.ListEntries(raw,func(string)bool{return true},func(name string,st filesystem.Stat,_ filesystem.FileTimes){
  typ:=uint8(1);if st.Mode()&unix.S_IFMT==unix.S_IFDIR{typ=2}
  result=append(result,filesystem.NewDirEntry(st.Inode(),name,typ))
 })
 return result,err
}
func(p *project)ReadFile(name string)([]byte,error){h,e:=p.open(name,false);if e!=nil{return nil,e};defer h.file.Close();st,e:=h.file.Stat();if e!=nil{return nil,e};if st.Size()>16<<20{return nil,fs.ErrInvalid};p.remember(h.name,h.file);return io.ReadAll(io.LimitReader(h.file,16<<20))}
// The SMB server observed an absent name. Another session can win before
// this call. Never fall back to opening or truncating the winner.
func(p *project)CreateExclusive(raw string,mode os.FileMode)error{
 name,e:=clean(raw);if e!=nil{return e}
 if e=p.allow(name,false,true);e!=nil{return e}
 dir,leaf,e:=p.parent(name);if e!=nil{return e};defer dir.Close()
 fd,e:=unix.Openat(int(dir.Fd()),leaf,unix.O_CREAT|unix.O_EXCL|unix.O_RDWR|unix.O_CLOEXEC|unix.O_NOFOLLOW,uint32(mode.Perm()&0777))
 if e!=nil{return e}
 f:=os.NewFile(uintptr(fd),name)
 p.remember(name,f)
 return f.Close()
}
func(p *project)WriteFile(raw string,data []byte,mode os.FileMode)error{
 name,e:=clean(raw);if e!=nil{return e}
 h,e:=p.open(raw,true)
 if errors.Is(e,fs.ErrNotExist) {
  if e=p.allow(name,false,true);e!=nil{return e}
  dir,leaf,e:=p.parent(name);if e!=nil{return e};defer dir.Close()
  fd,e:=unix.Openat(int(dir.Fd()),leaf,unix.O_CREAT|unix.O_EXCL|unix.O_RDWR|unix.O_CLOEXEC|unix.O_NOFOLLOW,uint32(mode.Perm()&0777))
  if e!=nil{return e};h=&handle{host:p,file:os.NewFile(uintptr(fd),name),name:name}
 }else if e!=nil{return e}
 defer h.file.Close();if _,e=h.check(true);e!=nil{return e}
 unlock,e:=h.beginWrite();if e!=nil{return e};defer unlock()
 if e=h.file.Truncate(0);e!=nil{return e};_,e=h.file.WriteAt(data,0);p.remember(h.name,h.file);return e
}
func(p *project)MkDir(raw string,mode os.FileMode)error{
 name,e:=clean(raw);if e!=nil{return e};if e=p.allow(name,true,true);e!=nil{return e}
 dir,leaf,e:=p.parent(name);if e!=nil{return e};defer dir.Close()
 return unix.Mkdirat(int(dir.Fd()),leaf,uint32(mode.Perm()))
}
func(p *project)remove(raw string,directory bool)error{
 h,e:=p.open(raw,false);if e!=nil{return e};defer h.file.Close()
 actual,info,e:=p.actual(h.file);if e!=nil||actual!=h.name||info.IsDir()!=directory{return fs.ErrPermission}
 if _,e=h.check(true);e!=nil{return e}
 dir,leaf,e:=p.parent(h.name);if e!=nil{return e};defer dir.Close()
 unlock,e:=h.beginWrite();if e!=nil{return e};defer unlock()
 flags:=0;if directory{flags=unix.AT_REMOVEDIR}
 return unix.Unlinkat(int(dir.Fd()),leaf,flags)
}
func(p *project)DeleteFile(name string)error{return p.remove(name,false)}
func(p *project)DeleteDir(name string)error{return p.remove(name,true)}
func(p *project)Rename(from,to string)error{return p.RenameWithReplace(from,to,true)}
func(p *project)RenameWithReplace(from,to string,replace bool)error{
 h,e:=p.open(from,false);if e!=nil{return e};defer h.file.Close()
 actual,info,e:=p.actual(h.file);if e!=nil||actual!=h.name{return fs.ErrPermission}
 if _,e=h.check(true);e!=nil{return e}
 if info.IsDir(){_,e=h.file.Readdirnames(1);if e!=io.EOF{return fs.ErrPermission}}
 dest,e:=clean(to);if e!=nil{return e}
 if e=p.allow(dest,info.IsDir(),true);e!=nil{return e}
 // Only replace a destination whose identity and policy we checked.
 exclusive:=true
 // Replacing a name requires permission to the existing object at that spelling.
 other,e:=p.open(to,false)
 if e==nil{
  defer other.file.Close();target,_,err:=p.actual(other.file)
  if err!=nil||target!=dest{return fs.ErrPermission}
  if _,err=other.check(true);err!=nil{return err}
  if !replace{return fs.ErrExist}
  if err=p.fresh(dest,other.file);err!=nil{return err}
  exclusive=false
 }else if !errors.Is(e,fs.ErrNotExist){return e}
 srcDir,src,e:=p.parent(h.name);if e!=nil{return e};defer srcDir.Close()
 dstDir,dst,e:=p.parent(dest);if e!=nil{return e};defer dstDir.Close()
 var targetFile *os.File
 if !exclusive {targetFile=other.file}
 unlock,e:=lockObjects(h.file,targetFile);if e!=nil{return e};defer unlock()
 current,e:=p.root.Lstat(h.name)
 if e!=nil{return e};if !os.SameFile(info,current){return writeConflict("rename source changed")}
 if e=p.fresh(h.name,h.file);e!=nil{return e}
 if !exclusive{
  current,e=p.root.Lstat(dest);if e!=nil{return e}
  checked,err:=other.file.Stat()
  if err!=nil{return err};if !os.SameFile(checked,current){return writeConflict("rename destination changed")}
  if e=p.fresh(dest,other.file);e!=nil{return e}
  e=unix.Renameat(int(srcDir.Fd()),src,int(dstDir.Fd()),dst)
 }else{
  e=unix.RenameatxNp(int(srcDir.Fd()),src,int(dstDir.Fd()),dst,unix.RENAME_EXCL)
 }
 if e!=nil{return e}
 p.seenMu.Lock();delete(p.seen,h.name);p.seenMu.Unlock()
 p.remember(dest,h.file)
 return nil
}
func(p *project)Truncate(raw string,size int64)error{
 h,e:=p.open(raw,true);if e!=nil{return e};defer h.file.Close()
 unlock,e:=h.beginWrite();if e!=nil{return e};defer unlock()
 e=h.file.Truncate(size);p.remember(h.name,h.file);return e
}
func(p *project)Symlink(target,name string)error{return fs.ErrPermission}
func(p *project)ReadLink(name string)(string,error){return "",fs.ErrPermission}
// Windows requests a 24-byte volume record during stat. The fixed fields use
// 18 bytes, leaving room for three UTF-16 characters in the volume label.
func(p *project)Label()string{return "AGL"}
func(p *project)Close()error{return p.root.Close()}
func run()error{
 var cfg struct{Root,Share,User,Password string;Port int}
 decoder:=json.NewDecoder(bufio.NewReader(os.Stdin));if err:=decoder.Decode(&cfg);err!=nil{return err}
 if cfg.Port!=0&&cfg.Port<1024||cfg.Port>65535||len(cfg.Password)<32||cfg.Share==""||cfg.User==""{return errors.New("invalid project host configuration")}
 root,err:=os.OpenRoot(cfg.Root);if err!=nil{return err};defer root.Close()
 replies:=make(chan []bool)
 go func(){
  for {
   var allowed []bool
   if err:=decoder.Decode(&allowed);err!=nil{os.Exit(0)} // owner exited or revoked this session
   replies<-allowed
  }
 }()
 host:=&project{root:root,directory:cfg.Root,replies:replies,output:json.NewEncoder(os.Stdout),seen:map[string]version{}}
 srv:=smb.New();srv.EncryptData=true;srv.AddUser(cfg.User,cfg.Password)
 if err:=srv.Share(cfg.Share,host,smb.RequireEncryption());err!=nil{return err}
 listener,err:=net.Listen("tcp4",net.JoinHostPort("127.0.0.1",strconv.Itoa(cfg.Port)))
 if err!=nil{return err}
 defer listener.Close()
 if err:=host.output.Encode(map[string]int{"port":listener.Addr().(*net.TCPAddr).Port});err!=nil{return err}
 return srv.Serve(listener)
}
func main(){if err:=run();err!=nil{log.Fatal(fmt.Errorf("project SMB: %w",err))}}
func(p *project)OpenFile(name string)(filesystem.File,error){
 h,e:=p.open(name,true);if errors.Is(e,fs.ErrPermission){h,e=p.open(name,false)}
 return h,e
}
func(h *handle)ReadAt(b []byte,off int64)(int,error){if _,e:=h.check(false);e!=nil{return 0,e};h.host.remember(h.name,h.file);return h.file.ReadAt(b,off)}
func(h *handle)WriteAt(b []byte,off int64)(int,error){
 if _,e:=h.check(true);e!=nil{return 0,e}
 unlock,err:=h.beginWrite();if err!=nil{return 0,err};defer unlock()
 n,e:=h.file.WriteAt(b,off);h.host.remember(h.name,h.file);return n,e
}
func(h *handle)Sync()error{return h.file.Sync()}
func(h *handle)Close()error{return h.file.Close()}
func(h *handle)Size()int64{info,e:=h.file.Stat();if e!=nil{return 0};return info.Size()}
func(h *handle)Truncate(size int64)error{
 if _,e:=h.check(true);e!=nil{return e}
 unlock,err:=h.beginWrite();if err!=nil{return err};defer unlock()
 e:=h.file.Truncate(size);h.host.remember(h.name,h.file);return e
}
var _ filesystem.WritableFile = (*handle)(nil)
