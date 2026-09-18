#!/usr/bin/env python3
"""TCP relay so Tart guests reach models.aglit.ai via the host IP (avoids CF 1010)."""
import socket
import threading
import select
import sys

LISTEN_HOST = sys.argv[1] if len(sys.argv) > 1 else "192.168.64.1"
LISTEN_PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 49443
UPSTREAM = ("models.aglit.ai", 443)


def pipe(src, dst):
    try:
        while True:
            ready, _, _ = select.select([src], [], [], 120)
            if not ready:
                break
            data = src.recv(65536)
            if not data:
                break
            dst.sendall(data)
    except OSError:
        pass
    finally:
        try:
            src.shutdown(socket.SHUT_RD)
        except OSError:
            pass
        try:
            dst.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def handle(client):
    try:
        upstream = socket.create_connection(UPSTREAM, 10)
    except OSError:
        client.close()
        return
    threading.Thread(target=pipe, args=(client, upstream), daemon=True).start()
    pipe(upstream, client)
    try:
        client.close()
    except OSError:
        pass
    try:
        upstream.close()
    except OSError:
        pass


def main():
    server = socket.socket()
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind((LISTEN_HOST, LISTEN_PORT))
    server.listen(128)
    while True:
        client, _ = server.accept()
        threading.Thread(target=handle, args=(client,), daemon=True).start()


if __name__ == "__main__":
    main()
