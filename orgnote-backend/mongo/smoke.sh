#!/bin/sh
# Only disposable containers and anonymous data; never attach the deployment volumes.
set -eu
cd "$(dirname "$0")"
name="orgnote-mongo-test-$(openssl rand -hex 8)"
image=mongo:5.0.9
export MONGO_INITDB_ROOT_USERNAME=fixture
MONGO_INITDB_ROOT_PASSWORD=$(openssl rand -hex 24)
export MONGO_INITDB_ROOT_PASSWORD

cleanup() {
  docker rm -fv "$name" >/dev/null || echo 'Test container cleanup failed' >&2
  docker volume rm "$name" >/dev/null || echo 'Test volume cleanup failed' >&2
}

start() {
  docker run -d -p 127.0.0.1::27017 --network "$name" --name "$name" --hostname "$name" \
    -e MONGO_INITDB_ROOT_USERNAME -e MONGO_INITDB_ROOT_PASSWORD \
    -e ORGNOTE_MONGO_MEMBER="$name" -v "$name:/data/db" -v "$PWD:/opt/orgnote:ro" \
    "$@" >/dev/null
}

query() {
  docker exec "$name" mongo --quiet --norc admin --eval '
    assert(db.auth(_getEnv("MONGO_INITDB_ROOT_USERNAME"), _getEnv("MONGO_INITDB_ROOT_PASSWORD")));
    const files = db.getSiblingDB("fixture").files;
  '"$1"
}

ready() {
  for attempt in $(seq 1 60); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  echo 'MongoDB did not become ready' >&2
  "$@"
}

primary() {
  ready docker exec "$name" mongo --quiet --norc --host 127.0.0.1 admin /opt/orgnote/primary.js
}

replica() {
  start --entrypoint sh "$image" /opt/orgnote/start.sh
  primary
}

docker network create "$name" >/dev/null
trap 'cleanup; docker network rm "$name" >/dev/null' EXIT

# Seed an authenticated standalone after the official temporary init process exits.
start "$image" --auth
ready docker exec "$name" sh -c 'test "$(cat /proc/1/comm)" = mongod'
ready query 'assert.commandWorked(db.runCommand({ ping: 1 }));'
query 'assert.writeOK(files.insert({ _id: 1 }));'
docker stop "$name" >/dev/null
docker rm -v "$name" >/dev/null
replica
docker run --rm --network "$name" -e MONGO_INITDB_ROOT_USERNAME -e MONGO_INITDB_ROOT_PASSWORD \
  "$image" mongo --quiet --norc "mongodb://$name:27017/admin?replicaSet=rs0" --eval '
    assert(db.auth(_getEnv("MONGO_INITDB_ROOT_USERNAME"), _getEnv("MONGO_INITDB_ROOT_PASSWORD")));
    assert.commandWorked(db.runCommand({ping: 1}));
  '
query '
  assert.eq(1, files.count());
  const session = db.getMongo().startSession();
  session.startTransaction();
  const tx = session.getDatabase("fixture");
  assert.writeOK(tx.files.insert({ _id: 2 }));
  assert.writeOK(tx.history.insert({ _id: 2 }));
  session.commitTransaction();
  session.startTransaction();
  assert.writeOK(tx.files.insert({ _id: 3 }));
  assert.writeOK(tx.history.insert({ _id: 3 }));
  session.abortTransaction();
  session.endSession();
'
docker restart "$name" >/dev/null
primary
query 'assert.eq(2, files.count()); assert.eq(1, files.getDB().history.count());'

# Also verify the empty-volume initialization path.
cleanup
replica
query 'assert.eq(0, files.count());'

# Let the Go driver exercise the repository against the disposable primary.
export ORGNOTE_TEST_MONGO_ADDR
ORGNOTE_TEST_MONGO_ADDR=$(docker port "$name" 27017/tcp)
(cd .. && go test -race -count=1 -run '^TestSyncReplica' ./app/repositories)
