#!/bin/sh
set -eu

# The Mongo image drops privileges after this wrapper. Keep the key with the volume.
key=/data/db/.orgnote-replica-key
if [ ! -e "$key" ]; then
  (umask 077; head -c 756 /dev/urandom | base64 > "$key.tmp")
  mv "$key.tmp" "$key"
fi
test -s "$key"
chown mongodb:mongodb "$key"
chmod 400 "$key"
exec /usr/local/bin/docker-entrypoint.sh mongod --config /opt/orgnote/mongod.conf --auth --replSet rs0 --bind_ip_all
