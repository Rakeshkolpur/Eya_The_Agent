#!/bin/sh
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
mkdir -p /dev /proc /sys /tmp/.X11-unix
chmod 1777 /tmp/.X11-unix
mount -t devtmpfs devtmpfs /dev
mount -t proc proc /proc
mount -t sysfs sys /sys
mkdir -p /dev/shm /dev/pts /run
mount -t tmpfs tmpfs /dev/shm
mount -t devpts devpts /dev/pts
for driver in failover net_failover virtio_net virtio_blk; do insmod /$driver.ko; done
ip link set lo up
ip link set eth0 up
ip addr add 10.0.2.15/24 dev eth0
ip route add default via 10.0.2.2
echo nameserver 10.0.2.3 >/etc/resolv.conf
echo '127.0.0.1 localhost eya' >/etc/hosts
hostname eya
if grep -qw provision /proc/cmdline; then
 trap 'poweroff -f' EXIT
 set -e
 echo 'Provisioning Alpine desktop'
 apk add --no-progress --no-cache xvfb openbox dillo mousepad pcmanfm xcalc xterm xdotool py3-pillow libxtst libxfixes font-dejavu dbus-x11
 adduser -D eya
 echo ready >/image-ready
 tar --exclude=usr/share/locale --exclude=usr/share/doc --exclude=usr/share/man -cf /dev/vda bin etc home lib media mnt opt root run sbin srv tmp usr var image-ready
 sync
 echo 'Image ready'
 poweroff -f
fi
ln -s /dev/vport*p1 /dev/eya
chown eya /dev/eya
export DISPLAY=:0
export LANG=C.UTF-8
dbus-uuidgen --ensure
mkdir -p /run/dbus
dbus-daemon --system
cat >/home/eya/start.html <<'EOF'
<html><body bgcolor="#edf4fc"><h1>Eya desktop</h1>
<p>Use the address bar to open a site. This page is inside your Linux browser.</p>
<form><input size="32"><input type="reset" value="Clear"></form>
EOF
for i in $(seq 1 100); do echo "<p>Workspace line $i</p>" >>/home/eya/start.html; done
echo '</body></html>' >>/home/eya/start.html
su eya -c '
 cd /home/eya
 export DISPLAY=:0
 Xvfb :0 -screen 0 1024x640x24 -extension GLX -nolisten tcp -noreset &
 for i in $(seq 1 100); do [ -S /tmp/.X11-unix/X0 ] && break; sleep .1; done
 exec dbus-run-session -- sh -c "openbox & sleep 1; python3 /bridge.py"
'
poweroff -f

