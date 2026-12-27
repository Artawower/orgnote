#!/bin/sh
# Only a disposable container with anonymous data; never attach the deployment volumes.
set -eu
cd "$(dirname "$0")"
name="orgnote-minio-test-$(openssl rand -hex 8)"
image=${ORGNOTE_TEST_MINIO_IMAGE:-cgr.dev/chainguard/minio:latest}
ORGNOTE_TEST_S3_USER=fixture
ORGNOTE_TEST_S3_PASSWORD=$(openssl rand -hex 24)
export ORGNOTE_TEST_S3_USER ORGNOTE_TEST_S3_PASSWORD

trap 'docker rm -fv "$name" >/dev/null || echo "Test container cleanup failed" >&2' EXIT
docker run -d -p 127.0.0.1::9000 --name "$name" \
  -e MINIO_ROOT_USER="$ORGNOTE_TEST_S3_USER" -e MINIO_ROOT_PASSWORD="$ORGNOTE_TEST_S3_PASSWORD" \
  "$image" server /data >/dev/null
ORGNOTE_TEST_S3_ENDPOINT=$(docker port "$name" 9000/tcp)
export ORGNOTE_TEST_S3_ENDPOINT
for attempt in $(seq 1 30); do
  if curl -fsS "http://$ORGNOTE_TEST_S3_ENDPOINT/minio/health/ready" >/dev/null 2>&1; then break; fi
  sleep 1
done
(cd .. && go test -race -count=1 -v -run '^TestS3Replica' ./app/infrastructure)
