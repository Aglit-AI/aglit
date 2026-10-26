"""Source-development SSH byte relay. Guest authorization remains inside SSH."""
import os, pathlib, socket, sys, threading
if os.name != 'nt':
    raise SystemExit('Windows source development required')
# CPython on Windows does not expose AF_UNIX. Use the OS Winsock API already
# used by OpenVMM, while retaining the same private, local endpoint and SSH bytes.
import ctypes
winsock = ctypes.WinDLL(str(pathlib.Path(os.environ['SystemRoot'])/'System32/ws2_32.dll'))
SOCKET = ctypes.c_size_t
winsock.socket.argtypes=[ctypes.c_int,ctypes.c_int,ctypes.c_int]
winsock.socket.restype=SOCKET
winsock.connect.argtypes=[SOCKET,ctypes.c_void_p,ctypes.c_int]
winsock.connect.restype=ctypes.c_int
winsock.closesocket.argtypes=[SOCKET]
kernel=ctypes.WinDLL(str(pathlib.Path(os.environ['SystemRoot'])/'System32/kernel32.dll'))
kernel.OpenProcess.argtypes=[ctypes.c_uint,ctypes.c_int,ctypes.c_uint]
kernel.OpenProcess.restype=ctypes.c_void_p
kernel.WaitForSingleObject.argtypes=[ctypes.c_void_p,ctypes.c_uint]
kernel.CloseHandle.argtypes=[ctypes.c_void_p]
class UnixAddress(ctypes.Structure):
    _fields_=[('family',ctypes.c_ushort),('path',ctypes.c_char*108)]
def native_unix_connect(path):
    raw=path.encode('utf-8')
    if len(raw)>107: raise ValueError('Short private Unix endpoint required')
    handle=winsock.socket(1,1,0)
    if handle==SOCKET(-1).value: raise OSError('Private Unix socket unavailable')
    address=UnixAddress();address.family=1;address.path=raw
    if winsock.connect(handle,ctypes.byref(address),ctypes.sizeof(address))!=0:
        winsock.closesocket(handle);raise OSError('Private Unix connection unavailable')
    # Windows CPython lacks Unix-path address conversion; its normal socket I/O
    # works with a connected native handle and supplies bounded nonblocking I/O.
    try: return socket.socket(family=1,type=socket.SOCK_STREAM,proto=0,fileno=handle)
    except Exception:
        winsock.closesocket(handle);raise

def open_guest(endpoint):
    endpoint = pathlib.Path(endpoint)
    if not endpoint.is_absolute() or endpoint.name != 'openvmm-v1.sock' or str(endpoint).startswith('\\\\') or len(str(endpoint)) > 107:
        raise ValueError('Original private VSocket endpoint required')
    conn = native_unix_connect(str(endpoint))
    conn.settimeout(12)
    conn.sendall(b'CONNECT 4022\n')
    reply = bytearray()
    while not reply.endswith(b'\n'):
        byte = conn.recv(1)
        if not byte or len(reply) > 100:
            conn.close()
            raise ValueError('Bounded VSocket handshake required')
        reply.extend(byte)
    if not reply.startswith(b'OK '):
        conn.close()
        raise ValueError('Original guest transport unavailable')
    conn.settimeout(3600)
    return conn

if len(sys.argv) == 2:
    import msvcrt
    msvcrt.setmode(0,os.O_BINARY);msvcrt.setmode(1,os.O_BINARY)
    conn = open_guest(sys.argv[1])
    def send():
        try:
            while True:
                block = os.read(0,65536)
                if not block:
                    conn.shutdown(socket.SHUT_RDWR);conn.close()
                    return
                conn.sendall(block)
        except OSError:
            conn.close()
    def owner_exit():
        parent=kernel.OpenProcess(0x100000,False,os.getppid())
        if parent:
            try: kernel.WaitForSingleObject(parent,0xffffffff)
            finally: kernel.CloseHandle(parent)
        try: conn.shutdown(socket.SHUT_RDWR)
        except OSError: pass
        conn.close()
    threading.Thread(target=owner_exit,daemon=True).start()
    threading.Thread(target=send,daemon=True).start()
    try:
        while True:
            block = conn.recv(65536)
            if not block:
                break
            sys.stdout.buffer.write(block);sys.stdout.buffer.flush()
    except OSError:
        pass
    finally:
        conn.close()
else:
    raise SystemExit('One original private endpoint required')
