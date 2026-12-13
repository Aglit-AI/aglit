#!/bin/bash
# Pin the SDK and its bundled BusyBox kernel outside the shared checkout.
set -eu
dir="$HOME/.aglit-ai/development/unkernel"
mkdir -p "$dir"
cd "$dir"
curl -fsSL https://registry.npmjs.org/unkernel/-/unkernel-0.3.0-261211-8c60aa6.tgz -o kernel.tgz
test "$(openssl dgst -sha512 -binary kernel.tgz | openssl base64 -A)" = 'jT9F0JIsmmdXmi2217tgIWDaE5HtquEUkrlj8mhFLBdKhTqlXebkZUqVgoavG6YUThvKMOQB9dnZreEOrpn+8g=='
tar xzf kernel.tgz
UNKERNEL_CACHE_DIR="$dir" node --input-type=module -e 'import {fetchDistro} from "./package/dist/node.mjs"; await fetchDistro("alpine")'
curl -fsSL https://dl-cdn.alpinelinux.org/alpine/v3.24/main/aarch64/busybox-extras-1.37.0-r32.apk -o extras.apk
test "$(shasum -a 256 extras.apk | cut -d' ' -f1)" = '6639907b8f56df44fa49efae5f28bdccd51af63db3b8e829d14ae480901a23bb'
curl -fsSL https://registry.npmjs.org/wland/-/wland-0.1.0-261208-e72f4c9.tgz -o wland.tgz
test "$(openssl dgst -sha512 -binary wland.tgz | openssl base64 -A)" = '39fQYg5H8MpqIjk5wNiKUWgLmUt7lDdP6awqsVP3YmWY7tATM5pJkilF0efVVWQyQfmyuisKUgXj7+eVpdcvzw=='
mkdir -p wland
tar xzf wland.tgz -C wland
