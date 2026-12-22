#!/bin/sh
set -eu

migrate -source file://migrations -database "mongodb://${MONGO_USERNAME}:${MONGO_PASSWORD}@${MONGO_URL}:${MONGO_PORT}/orgnote?authSource=admin${MONGO_REPLICA_SET:+&replicaSet=${MONGO_REPLICA_SET}}" up
