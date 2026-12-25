set -euo pipefail
umask 022
p=initial
mkdir "$p"
mkdir -p "$p"/{usr/bin,usr/lib/aarch64-linux-gnu,proc,sys,dev,image,home,tmp,etc/ssl/certs,modules}
cp -p "$W"/packaging/macos/guest/* "$p/"
chmod 755 "$p"/{init,startup,network,session}
cp -p root/usr/bin/{busybox,bwrap} depot/usr/sbin/mke2fs "$p/usr/bin/"
cp depot/etc/mke2fs.conf "$p/etc/"
cat depot/usr/share/ca-certificates/mozilla/*.crt >"$p/etc/ssl/certs/ca-certificates.crt"
cp -a root/usr/lib/aarch64-linux-gnu/. "$p/usr/lib/aarch64-linux-gnu/"
cp -a root/usr/lib/ld-linux-aarch64.so.1 "$p/usr/lib/"
cp root/modules/*.ko "$p/modules/"
printf "root:x:0:0:root:/root:/bin/sh\nlocalai:x:1000:1000:localai:/home/localai:/bin/sh\n" >"$p/etc/passwd"
printf "root:x:0:\nlocalai:x:1000:\n" >"$p/etc/group"
printf '127.0.0.1 localhost\n::1 localhost\n' >"$p/etc/hosts"
echo 'hosts: files dns' > "$p/etc/nsswitch.conf"
ln -sfn usr/bin "$p/bin"; ln -sfn usr/lib "$p/lib"
for i in sh su mount poweroff sleep cat id touch readlink ip env grep rm ls mkdir cp mv pwd date printf wc chmod sed awk echo sort find tar gzip; do ln -sf busybox "$p/usr/bin/$i";done
(cd "$p";find . -print0|LC_ALL=C sort -z|cpio --quiet --null -o --format=newc --owner=0:0)|gzip -1 > session.initrd
