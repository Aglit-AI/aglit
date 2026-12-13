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
ldd /usr/bin/dillo
mkdir -p /usr/local/bin
mkdir -p /home/user/site
cp /data/*.html /home/user/site/
cat >/usr/local/bin/start-browser <<'RUN'
#!/bin/sh
exec >/tmp/dillo.log 2>&1
set -ex
cd /home/user/site
python3 -m http.server 8787 --bind 127.0.0.1 &
i3 &
while true; do
  if wget -q -O /dev/null http://127.0.0.1:8787/home.html; then break; fi
  sleep 1
done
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
  for tick in 1 2 3 4 5 6 7 8 9 10 11 12; do
    sleep 10
    echo "Guest processes: $(ps -o comm | tr '\n' ' ')"
    if [ -s /tmp/dillo.log ]; then tail -10 /tmp/dillo.log; fi
  done
) &
exec /sbin/init
