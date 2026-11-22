#!/usr/bin/env python3
"""Compile pinned CLIProxyAPI as a native mobile archive; never starts its service."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tarfile

COMMIT = 'ceb045a129d43f805e93a5e4aef3a59b108f34f7'
ARCHIVE_SHA256 = 'f4d23cd79d113a7ecbfe6964c6d2712ae75f7997b998990168815f72beccfdb1'


def replace_once(path, old, new):
    text = path.read_text()
    if new in text:
        return
    if text.count(old) != 1:
        raise RuntimeError('Pinned listener adaptation does not match: ' + str(path))
    path.write_text(text.replace(old, new))


def append_once(path, addition):
    text = path.read_text()
    if addition not in text:
        path.write_text(text + addition)


def cancel_build(_signal, _frame):
    raise SystemExit("Native proxy build cancelled")


def main():
    signal.signal(signal.SIGTERM, cancel_build)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-archive', type=Path, required=True)
    parser.add_argument('--go', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--cache-root', type=Path, required=True)
    parser.add_argument('--target', choices=['simulator', 'device', 'android'], default='simulator')
    parser.add_argument('--android-abi', choices=['arm64-v8a', 'armeabi-v7a', 'x86_64', 'x86'])
    parser.add_argument('--android-ndk', type=Path)
    args = parser.parse_args()
    if args.target == 'android' and (not args.android_abi or not args.android_ndk):
        parser.error('Android ABI and existing NDK required')
    if args.source_archive.stat().st_size > 30_000_000 or hashlib.sha256(args.source_archive.read_bytes()).hexdigest() != ARCHIVE_SHA256:
        raise RuntimeError('Pinned upstream source archive required')
    version = subprocess.check_output([str(args.go), 'version'], text=True).strip()
    if version != 'go version go1.26.10 darwin/arm64':
        raise RuntimeError('Use the desktop-pinned Go1.26.10 arm64 toolchain: ' + version)
    args.output.mkdir(parents=True, exist_ok=True)
    if shutil.disk_usage(args.output).free < 2 * 1024**3:
        raise RuntimeError('At least 2GiB free required for focused native build')
    source = args.output / ('CLIProxyAPI-' + COMMIT)
    if args.target == 'android':
        owner = {'kind': 'aglit-android-proxy-v1', 'source': COMMIT, 'abi': args.android_abi}
        marker = args.output / 'owner.json'
        if marker.exists():
            if json.loads(marker.read_text()) != owner:
                raise RuntimeError('Existing native proxy source belongs to another owner')
        elif source.exists():
            raise RuntimeError('Existing unowned native proxy source preserved')
        else:
            marker.write_text(json.dumps(owner))
    elif source.exists():
        raise RuntimeError('Choose a fresh task-owned output directory; existing source preserved')
    if not source.exists():
        with tarfile.open(args.source_archive) as archive:
            members = archive.getmembers()
            if sum(member.size for member in members) > 300_000_000:
                raise RuntimeError('Source expansion exceeds bound')
            for member in members:
                target = (args.output / member.name).resolve()
                if not str(target).startswith(str(args.output.resolve()) + '/') or not (member.isfile() or member.isdir()):
                    raise RuntimeError('Unsafe source archive entry')
            archive.extractall(args.output)

    license_file = source / 'LICENSE'
    if hashlib.sha256(license_file.read_bytes()).hexdigest() != '879792e89cf1bdd6a8d446033ec87e30496f97dcafc4656dc53f641509b346a6':
        raise RuntimeError('Desktop-pinned upstream license required')
    shutil.copyfile(license_file, args.output / 'CLIProxyAPI-LICENSE')

    # SDK Server.Start owns its listener but has no public injection option.
    # Preserve a real prebound loopback :0 listener through startup: no port
    # guessing, reserve-close race or interface expansion. No auth code changes.
    options = source / 'internal/api/server_options.go'
    replace_once(options, '"context"', '"context"\n "net"')
    if '\n listener net.Listener' not in options.read_text():
        replace_once(options, 'type serverOptionConfig struct {', 'type serverOptionConfig struct {\n listener net.Listener')
    append_once(options, '\n// WithListener accepts a caller-owned prebound native listener.\nfunc WithListener(listener net.Listener) ServerOption { return func(cfg *serverOptionConfig) { cfg.listener = listener } }\n')
    server = source / 'internal/api/server.go'
    replace_once(server, 'type Server struct {', 'type Server struct {\n initialListener net.Listener')
    replace_once(server, 's := &Server{', 's := &Server{\n initialListener: optionState.listener,')
    replace_once(server, 'listener, errListen := net.Listen("tcp", addr)', 'listener := s.initialListener\n var errListen error\n if listener == nil { listener, errListen = net.Listen("tcp", addr) }')
    # OAuth management waiters use Background contexts. Hold native lifecycle
    # ownership across the complete credential commit, including runtime sync.
    # Stop waits an in-flight save; cancelled late waiters cannot enter another.
    replace_once(options, 'type serverOptionConfig struct {', 'type serverOptionConfig struct {\n nativeOAuthSaveGuard func() (func(), error)')
    append_once(options, '\nfunc WithNativeOAuthSaveGuard(guard func() (func(), error)) ServerOption { return func(cfg *serverOptionConfig) { cfg.nativeOAuthSaveGuard = guard } }\n')
    handler = source / 'internal/api/handlers/management/handler.go'
    replace_once(handler, 'type Handler struct {', 'type Handler struct {\n nativeOAuthSaveGuard func() (func(), error)')
    append_once(handler, '\nfunc (h *Handler) SetNativeOAuthSaveGuard(guard func() (func(), error)) { h.nativeOAuthSaveGuard = guard }\n')
    replace_once(server, 's.mgmt.SetPluginHost(optionState.pluginHost)', 's.mgmt.SetPluginHost(optionState.pluginHost)\n s.mgmt.SetNativeOAuthSaveGuard(optionState.nativeOAuthSaveGuard)')
    fields = source / 'internal/api/handlers/management/auth_files_fields.go'
    signature = 'func (h *Handler) saveTokenRecord(ctx context.Context, record *coreauth.Auth) (string, error) {'
    replace_once(fields, signature, signature + '\n if h.nativeOAuthSaveGuard != nil { release, err := h.nativeOAuthSaveGuard(); if err != nil { return "", err }; defer release() }')
    entry = source / 'cmd/aglit-mobile-embed'
    entry.mkdir(exist_ok=True)
    shutil.copyfile(Path(__file__).with_name('main.go'), entry / 'main.go')
    shutil.copyfile(Path(__file__).with_name('pool_loopback.go'), entry / 'pool_loopback.go')
    args.cache_root.mkdir(parents=True, exist_ok=True)
    env = {**os.environ, 'CGO_ENABLED': '1', 'GOTOOLCHAIN': 'local', 'GOMAXPROCS': '2',
           'GOCACHE': str(args.cache_root / 'build-cache'), 'GOMODCACHE': str(args.cache_root / 'mod-cache')}
    if args.target == 'android':
        targets = {'arm64-v8a': ('arm64', 'aarch64-linux-android'), 'armeabi-v7a': ('arm', 'armv7a-linux-androideabi'),
                   'x86_64': ('amd64', 'x86_64-linux-android'), 'x86': ('386', 'i686-linux-android')}
        if args.android_abi not in targets or not args.android_ndk:
            raise RuntimeError('Android ABI and existing NDK required')
        arch, compiler = targets[args.android_abi]
        cc = args.android_ndk / 'toolchains/llvm/prebuilt/darwin-x86_64/bin' / (compiler + '24-clang')
        if not cc.is_file():
            raise RuntimeError('Android NDK compiler unavailable')
        env.update(GOOS='android', GOARCH=arch, CC=str(cc), CGO_LDFLAGS='-llog -Wl,-z,max-page-size=16384 -Wl,-soname,libaglit_mobile_proxy.so')
        if arch == 'arm': env['GOARM'] = '7'
        artifact = args.output / 'libaglit_mobile_proxy.so'
    else:
        sdk = 'iphonesimulator' if args.target == 'simulator' else 'iphoneos'
        sdk_path = subprocess.check_output(['xcrun', '--sdk', sdk, '--show-sdk-path'], text=True).strip()
        target = 'arm64-apple-ios15.1' + ('-simulator' if args.target == 'simulator' else '')
        env.update(GOOS='ios', GOARCH='arm64', CC='/usr/bin/clang',
                   CGO_CFLAGS='-target ' + target + ' -isysroot ' + sdk_path,
                   CGO_LDFLAGS='-target ' + target + ' -isysroot ' + sdk_path)
        artifact = args.output / ('aglit-oauth-proxy-' + args.target + '-arm64.a')
    project_module = Path(__file__).resolve().parents[3] / 'packages/mobile-app/native/project-smb'
    subprocess.run([str(args.go), 'mod', 'edit', '-require=aglit.ai/mobile-project-smb@v0.0.0',
                    '-replace=aglit.ai/mobile-project-smb=' + str(project_module)], cwd=source, env=env, check=True)
    sums = source / 'go.sum'
    sums.write_text('\n'.join(sorted(set(sums.read_text().splitlines()) |
                                     set((project_module / 'go.sum').read_text().splitlines()))) + '\n')
    command = [str(args.go), 'build', '-mod=mod', '-p', '2', '-buildmode=' + ('c-shared' if args.target == 'android' else 'c-archive'), '-o', str(artifact), './cmd/aglit-mobile-embed']
    if args.target == 'android':
        # anet's Android interface workaround requires this with Go >= 1.23:
        # https://github.com/wlynxg/anet#go-1230-support
        command[2:2] = ['-ldflags=-checklinkname=0']
    with (args.output / 'build.log').open('w') as log:
        process = subprocess.Popen(command, cwd=source, env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            result = process.wait(timeout=600)
        except BaseException:
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()
            raise
    if result:
        raise RuntimeError('Native compilation failed; inspect task-owned build.log')
    print(artifact)
    print(artifact.with_suffix('.h'))


if __name__ == '__main__':
    main()
