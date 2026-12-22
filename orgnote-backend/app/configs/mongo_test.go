package configs

import "testing"

func TestMongoURIStandalone(t *testing.T) {
	t.Setenv("MONGO_URL", "")
	t.Setenv("MONGO_REPLICA_SET", "")
	if mongoURI() != "mongodb://127.0.0.1:27017" {
		t.Fatal("unexpected default MongoDB address")
	}
}

func TestMongoURIReplicaSet(t *testing.T) {
	t.Setenv("MONGO_URL", "mongo-test")
	t.Setenv("MONGO_USERNAME", "example")
	t.Setenv("MONGO_PASSWORD", "p@ss/word")
	t.Setenv("MONGO_PORT", "27018")
	t.Setenv("MONGO_REPLICA_SET", "rs0")
	if mongoURI() != "mongodb://example:p%40ss%2Fword@mongo-test:27018/?replicaSet=rs0" {
		t.Fatal("unexpected replica set URI")
	}
}
