#!/bin/bash
# Installs the signer on an Ubuntu server with systemd. For a HUMAN to review and run:
#
#   sudo ./install.sh /path/to/node-vXX.Y.Z-linux-<arch>.tar.xz <sha256 from nodejs.org SHASUMS256.txt>
#
# Creates the unprivileged service user, installs root-owned code, a private data directory, a
# hardened systemd unit and example config. It does not start the service and does not touch SSH.
# Re-running updates the code and keeps the data.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 022

SIGNER_USER=iosigner
PREFIX=/opt/agent-payment-hub
DATA=/var/lib/agent-payment-hub
UNIT=/etc/systemd/system/agent-payment-hub.service
SOURCES="constants units fsutil ledger settings wallets tx chain badge engine server daemon admin"

die() { echo "install: $*" >&2; exit 1; }

[ "$(uname -s)" = Linux ] || die "this installer is for a Linux server"
[ "$(id -u)" -eq 0 ] || die "run with sudo"
[ -d /run/systemd/system ] || die "systemd is required"
[ $# -eq 2 ] || die "usage: sudo ./install.sh <node tarball> <sha256>"
HERE=$(cd "$(dirname "$0")" && pwd -P)

STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

fetch() {
  [ -f "$1" ] && [ ! -L "$1" ] || die "not a regular file: $1"
  cp -- "$1" "$2"
}

fetch "$1" "$STAGE/node.tar"
actual=$(sha256sum "$STAGE/node.tar" | cut -d' ' -f1)
[ "$actual" = "$2" ] || die "node tarball checksum mismatch ($actual)"

NEW="$STAGE/prefix"
mkdir -p "$NEW/node" "$NEW/app/src" "$NEW/bin" "$STAGE/home"
tar -xf "$STAGE/node.tar" -C "$NEW/node" --strip-components 1 --no-same-owner
fetch "$HERE/package.json" "$NEW/app/package.json"
fetch "$HERE/package-lock.json" "$NEW/app/package-lock.json"
for name in $SOURCES; do
  fetch "$HERE/src/$name.js" "$NEW/app/src/$name.js"
done

# Dependencies are downloaded here, checked against the lockfile hashes, with install scripts off.
: > "$STAGE/npmrc-user"
: > "$STAGE/npmrc-global"
(
  cd "$NEW/app"
  env -i HOME="$STAGE/home" PATH="$NEW/node/bin:/usr/bin:/bin" \
    "$NEW/node/bin/node" "$NEW/node/lib/node_modules/npm/bin/npm-cli.js" ci \
    --omit=dev --ignore-scripts --no-audit --no-fund \
    --userconfig="$STAGE/npmrc-user" --globalconfig="$STAGE/npmrc-global" \
    --registry=https://registry.npmjs.org/ --cache="$STAGE/cache"
)

cat > "$NEW/bin/hub-admin" <<WRAPPER
#!/bin/sh
cd / && exec /usr/bin/env -i PATH=/usr/bin:/bin HUB_DATA=$DATA $PREFIX/node/bin/node $PREFIX/app/src/admin.js "\$@"
WRAPPER

chown -R root:root "$NEW"
chmod -R u=rwX,go=rX "$NEW"
chmod 755 "$NEW/bin/hub-admin"
"$NEW/node/bin/node" --version >/dev/null || die "the node binary does not run on this machine"

if ! id "$SIGNER_USER" >/dev/null 2>&1; then
  useradd --system --user-group --no-create-home --home-dir "$DATA" --shell /usr/sbin/nologin "$SIGNER_USER"
fi

[ -L "$PREFIX" ] && die "$PREFIX is a symbolic link"
rm -rf "$PREFIX.old"
if [ -e "$PREFIX" ]; then mv "$PREFIX" "$PREFIX.old"; fi
mv "$NEW" "$PREFIX"
chmod 755 "$PREFIX"
rm -rf "$PREFIX.old"

[ -L "$DATA" ] && die "$DATA is a symbolic link"
install -d -o "$SIGNER_USER" -g "$SIGNER_USER" -m 700 "$DATA" "$DATA/keys"
for name in config policy clients; do
  if [ ! -e "$DATA/$name.json" ]; then
    fetch "$HERE/examples/$name.json" "$STAGE/$name.json"
    install -o "$SIGNER_USER" -g "$SIGNER_USER" -m 600 "$STAGE/$name.json" "$DATA/$name.json"
  fi
done

fetch "$HERE/deploy/agent-payment-hub.service" "$STAGE/unit"
install -o root -g root -m 644 "$STAGE/unit" "$UNIT"
systemctl daemon-reload

cat <<DONE

Installed: code in $PREFIX (root), data in $DATA ($SIGNER_USER, mode 700), unit $UNIT.
The service has not been started. The example config is dry run and the example wallet is disabled.
If it was already running: systemctl restart agent-payment-hub
Next: README.md, "Setup", from step 3.
DONE
