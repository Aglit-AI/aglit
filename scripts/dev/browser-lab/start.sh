set -ex
cd /
cat /etc/alpine-release
for pkg in /data/fltk*.apk /data/dillo*.apk; do
  apk verify "$pkg"
  case "$pkg" in
    *fltk*) tar xzf "$pkg" usr ;;
    *dillo*) tar xzf "$pkg" usr etc ;;
  esac
done
if [ -e /data/counter.html ]; then
  if [ ! -e /opt/midori-ready ]; then
    for pkg in /data/*.apk; do
      case "$pkg" in *fltk*|*dillo*) continue ;; esac
      apk verify "$pkg"
      tar xzf "$pkg" --exclude='.SIGN.*' --exclude='.PKGINFO' --exclude='.*-install'
    done
    mkdir -p /opt
    touch /opt/midori-ready
  fi
  ldd /usr/bin/midori 2>&1 | grep -E 'Error loading|not found' | head -20
  if command -v glib-compile-schemas; then glib-compile-schemas /usr/share/glib-2.0/schemas; fi
fi
ldd /usr/bin/dillo
mkdir -p /usr/local/bin
mkdir -p /home/user/site
cp /data/*.html /home/user/site/
cat >/usr/local/bin/start-browser <<'RUN'
#!/bin/sh
exec >/tmp/dillo.log 2>&1
set -ex
cd /home/user/site
i3 &
if [ -e /data/wiki ]; then
  export http_proxy=http://127.0.0.1:8890/
  exec /usr/bin/dillo http://en.wikipedia.org/wiki/Potato
fi
python3 -m http.server 8787 --bind 127.0.0.1 &
while true; do
  if wget -q -O /dev/null http://127.0.0.1:8787/home.html; then break; fi
  sleep 1
done
if [ -e counter.html ]; then
  export LIBGL_ALWAYS_SOFTWARE=1
  export WEBKIT_DISABLE_COMPOSITING_MODE=1 JSC_useJIT=false
  exec /usr/libexec/webkit2gtk-4.0/MiniBrowser http://127.0.0.1:8787/counter.html
fi
exec /usr/bin/dillo http://127.0.0.1:8787/home.html
RUN
chmod +x /usr/local/bin/start-browser
sed -i '/^exec /d' /home/user/.config/i3/config
ls /usr/share/xsessions/
sed -i 's|^Exec=.*|Exec=/usr/local/bin/start-browser|' /usr/share/xsessions/i3.desktop
cat /usr/share/xsessions/i3.desktop
# Report the guest process state to the boot console without exporting guest files.
(
  set +x
  for tick in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24; do
    sleep 10
    echo "Guest processes: $(ps -o comm | tr '\n' ' ')"
    if [ -s /tmp/dillo.log ]; then tail -10 /tmp/dillo.log; fi
  done
) &
exec /sbin/init
