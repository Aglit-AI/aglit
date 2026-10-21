#!/usr/bin/env python3
"""Private pipe only: actual Darwin launch environment, never a terminal report.

Process occurrence layout and KERN_PROCARGS2 boundary follow the canonical
package-output-native-custody.py reader. That reader deliberately excludes the
environment; this separate migration reader requires the exact native argv.
"""
import ctypes,json,os,re,struct,sys
sys.dont_write_bytecode=True
class BsdInfo(ctypes.Structure):
    _fields_=[(name,ctypes.c_uint32) for name in ('flags','status','xstatus','pid','parent','uid','gid','ruid','rgid','saved_uid','saved_gid','reserved')]
    _fields_ += [('comm',ctypes.c_char*16),('name',ctypes.c_char*32)]
    _fields_ += [(name,ctypes.c_uint32) for name in ('files','group','job_count','tty_device','tty_group')]
    _fields_ += [('nice',ctypes.c_int32),('start_seconds',ctypes.c_uint64),('start_microseconds',ctypes.c_uint64)]
def need(value):
    if not value: raise ValueError('Original kernel launch context unavailable or changed')
def occurrence(pid):
    need(sys.platform=='darwin' and os.getuid()==501 and type(pid) is int and 0<pid<=2147483647)
    value=BsdInfo(); fn=ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True).proc_pidinfo
    fn.argtypes=[ctypes.c_int,ctypes.c_int,ctypes.c_uint64,ctypes.c_void_p,ctypes.c_int]; fn.restype=ctypes.c_int
    need(ctypes.sizeof(value)==136 and fn(pid,3,0,ctypes.byref(value),ctypes.sizeof(value))==ctypes.sizeof(value) and value.pid==pid and value.uid==os.getuid() and value.start_seconds>0 and value.start_microseconds<1000000)
    return {'pid':value.pid,'ppid':value.parent,'pgid':value.group,'uid':value.uid,'startSeconds':str(value.start_seconds),'startMicroseconds':str(value.start_microseconds)}
def capture(request):
    need(set(request)=={'pid','argv'} and isinstance(request['argv'],list) and 0<len(request['argv'])<=64 and all(isinstance(v,str) and '\0' not in v for v in request['argv']))
    pid=request['pid']; before=occurrence(pid); mib=(ctypes.c_int*3)(1,49,pid); length=ctypes.c_size_t()
    fn=ctypes.CDLL(None,use_errno=True).sysctl;fn.argtypes=[ctypes.POINTER(ctypes.c_int),ctypes.c_uint,ctypes.c_void_p,ctypes.POINTER(ctypes.c_size_t),ctypes.c_void_p,ctypes.c_size_t];fn.restype=ctypes.c_int
    need(fn(mib,3,None,ctypes.byref(length),None,0)==0 and 4<length.value<=2*1024**2)
    buffer=ctypes.create_string_buffer(length.value)
    try:
        need(fn(mib,3,buffer,ctypes.byref(length),None,0)==0)
        raw=buffer.raw[:length.value];argc=struct.unpack_from('=i',raw)[0];need(argc==len(request['argv']))
        at=raw.find(b'\0',4);need(at>=4);executable=raw[4:at].decode('utf8','strict')
        while at<len(raw) and raw[at]==0:at+=1
        argv=[]
        for _ in range(argc):
            end=raw.find(b'\0',at);need(end>=at);argv.append(raw[at:end].decode('utf8','strict'));at=end+1
        need(argv==request['argv'] and os.path.realpath(executable)==os.path.realpath(argv[0]))
        environment={};total=0
        while at<len(raw) and raw[at]!=0:
            end=raw.find(b'\0',at);need(end>at);entry=raw[at:end].decode('utf8','strict');at=end+1
            name,separator,value=entry.partition('=');total+=len(entry.encode('utf8'))
            need(separator=='=' and re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,127}',name) and name not in environment and len(environment)<512 and total<=262144)
            environment[name]=value
        need(environment and occurrence(pid)==before)
        return {'occurrence':before,'argv':argv,'executable':executable,'environment':environment}
    finally: ctypes.memset(ctypes.addressof(buffer),0,ctypes.sizeof(buffer))
if __name__=='__main__':
    try:
        raw=sys.stdin.buffer.read(65537);need(len(raw)<=65536);request=json.loads(raw.decode('utf8','strict'));result=capture(request)
        sys.stdout.write(json.dumps(result,separators=(',',':')))
    except Exception:
        sys.stderr.write('Original kernel launch context unavailable or changed\n');raise SystemExit(1)
