#!/usr/bin/env bash
# Offline rebuild from the exact files listed in sources.txt.
set -euo pipefail
umask 022
export LC_ALL=C TZ=UTC SOURCE_DATE_EPOCH=1794268800
[[ $(uname -sm) == 'Linux x86_64' ]] || { echo 'Require native Linux x86_64' >&2; exit 2; }
: "${1:?usage: build.sh MATERIALS OUTPUT}" "${2:?output directory required}"
here=$(dirname "$(realpath "$0")")
materials=$(realpath "$1")
mkdir -p "$2"
out=$(realpath "$2")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
src=$work/source
deps=$work/deps
pkg=$work/runtime
source_pkg=$work/corresponding-source
jobs=${JOBS:-8}
mkdir -p "$src" "$source_pkg/materials"
install -m644 "$here"/{sources.txt,build.sh,smoke.py} "$source_pkg/"
while read -r digest name url; do
  (cd "$materials" && printf '%s  %s\n' "$digest" "$name" | sha256sum -c -)
  install -m644 "$materials/$name" "$source_pkg/materials/"
  case "$name" in
    *.tar.gz|*.tar.xz|*.tar.bz2) python3 -m tarfile -e "$materials/$name" "$src" ;;
  esac
done < "$here/sources.txt"

(cd "$src/musl-1.2.6"
 ./configure --prefix="$work/musl" --disable-shared --enable-wrapper=gcc
 make -j"$jobs"
 make install)
export CC="$work/musl/bin/musl-gcc" CFLAGS="-O2 -ffile-prefix-map=$work=/build" LDFLAGS=-static
(cd "$src/zlib-1.4"
 ./configure --static --prefix="$deps"
 make -j"$jobs"
 make install)
(cd "$src/mbedtls-3.6.8"
 make -j"$jobs" lib CC="$CC" CFLAGS="$CFLAGS"
 cp -R include/mbedtls include/psa "$deps/include/"
 cp library/libmbed*.a "$deps/lib/")
(cd "$src/curl-8.23.0"
 PKG_CONFIG=/bin/false CPPFLAGS="-I$deps/include" LDFLAGS="-static -L$deps/lib" \
 ./configure --prefix="$deps" --with-mbedtls="$deps" --with-zlib="$deps" \
   --disable-shared --enable-static --disable-docs --disable-manual --disable-ldap --disable-ldaps \
   --without-libpsl --without-libidn2 --without-brotli --without-zstd --without-nghttp2 \
   --without-nghttp3 --without-libssh2 --without-openssl --without-ca-path \
   --with-ca-bundle=/etc/ssl/certs/ca-certificates.crt
 make -j"$jobs" -C lib
 make -C lib install
 make -C include install)

core=$pkg/libexec/git-core
mkdir -p "$pkg/bin" "$core" "$pkg/etc" "$pkg/licenses" "$pkg/ssl/certs"
cd "$src/git-2.56.1"
helpers=(git-submodule git-merge-octopus git-merge-one-file git-merge-resolve git-sh-setup git-sh-i18n git-sh-i18n--envsubst)
make -j"$jobs" git git-remote-http "${helpers[@]}" \
  prefix=/usr sysconfdir=etc RUNTIME_PREFIX=YesPlease NO_RUST=YesPlease NO_GETTEXT=YesPlease NO_PERL=YesPlease \
  NO_TCLTK=YesPlease NO_PYTHON=YesPlease NO_EXPAT=YesPlease NO_OPENSSL=YesPlease NO_REGEX=YesPlease \
  FSMONITOR_DAEMON_BACKEND= FSMONITOR_OS_SETTINGS= CC="$CC" CFLAGS="$CFLAGS -I$deps/include" \
  LDFLAGS="-static -L$deps/lib" CURL_CONFIG="$src/curl-8.23.0/curl-config" \
  CURL_CFLAGS="-I$deps/include" CURL_LDFLAGS="-lcurl -lmbedtls -lmbedx509 -lmbedcrypto -lz"
install -m755 git "$pkg/bin/git"
install -m755 git-remote-http "$core/git-remote-https"
install -m755 "${helpers[@]}" "$core/"
for elf in "$pkg/bin/git" "$core/git-remote-https" "$core/git-sh-i18n--envsubst"; do
  strip "$elf"
  if readelf -lW "$elf" | grep -q INTERP || readelf -dW "$elf" | grep -q NEEDED; then
    echo "Unexpected dynamic dependency in $elf" >&2; exit 1
  fi
done
for command in upload-pack receive-pack upload-archive; do
  printf '#!/bin/sh\nexec "${0%%/*}/../../bin/git" %s "$@"\n' "$command" > "$core/git-$command"
  chmod 755 "$core/git-$command"
done
printf '#!/bin/sh\nexec "${0%%/*}/git-remote-https" "$@"\n' > "$core/git-remote-http"
chmod 755 "$core/git-remote-http"
make -C templates install template_instdir="$pkg/share/git-core/templates"
printf '[http]\n\tsslCAInfo = %%(prefix)/ssl/certs/ca-bundle.crt\n' > "$pkg/etc/gitconfig"
install -m644 "$materials/cacert-2026-11-05.pem" "$pkg/ssl/certs/ca-bundle.crt"
install -m644 COPYING "$pkg/licenses/Git.txt"
install -m644 sha1dc/LICENSE.txt "$pkg/licenses/SHA1DC.txt"
install -m644 reftable/LICENSE "$pkg/licenses/Reftable.txt"
install -m644 "$src/musl-1.2.6/COPYRIGHT" "$pkg/licenses/musl.txt"
install -m644 "$src/zlib-1.4/LICENSE" "$pkg/licenses/zlib.txt"
install -m644 "$src/mbedtls-3.6.8/LICENSE" "$pkg/licenses/Mbed-TLS.txt"
install -m644 "$src/curl-8.23.0/COPYING" "$pkg/licenses/curl.txt"
install -m644 "$materials/MPL-2.0.txt" "$pkg/licenses/Mozilla-CA.txt"
install -m644 "$here/sources.txt" "$pkg/sources.txt"
name=auriga-git-linux-x64-2.56.1-1
cat > "$pkg/SOURCE.txt" <<EOF
Git 2.56.1, musl 1.2.6, zlib 1.4, curl 8.23.0, Mbed TLS 3.6.8 (GPLv2 option), Mozilla CA 2026-11-05.
See licenses/ for notices and sources.txt for each upstream URL and SHA-256.
Complete corresponding source and offline build recipe: $name-source.tar.gz.
https://git.hansjone.top/api/packages/hansjone/generic/auriga-git-linux-x64/2.56.1-1/$name-source.tar.gz
From the extracted source directory: bash build.sh materials output
Build tools: native x86_64 Linux, GCC, GNU make/binutils/tar, gzip, Python 3, Perl, POSIX build utilities.
EOF
python3 "$here/smoke.py" "$pkg"
pack() {
  tar --sort=name --format=gnu --owner=0 --group=0 --numeric-owner --mtime="@$SOURCE_DATE_EPOCH" -C "$1" -cf - . | gzip -n -9 > "$2"
}
pack "$pkg" "$work/$name.tar.gz"
pack "$source_pkg" "$work/$name-source.tar.gz"
cp "$work/$name.tar.gz" "$work/$name-source.tar.gz" "$out/"
(cd "$out" && sha256sum "$name.tar.gz" "$name-source.tar.gz")
