package repositories

import (
	"context"
	"errors"
	"orgnote/app/models"
	"os"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
)

func syncTestDatabase(t *testing.T) *mongo.Database {
	t.Helper()
	addr := os.Getenv("ORGNOTE_TEST_MONGO_ADDR")
	if addr == "" {
		t.Skip("run sh mongo/smoke.sh to test on the disposable replica set")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	auth := options.Credential{Username: "fixture", Password: os.Getenv("MONGO_INITDB_ROOT_PASSWORD"), AuthSource: "admin"}
	opts := options.Client().SetHosts([]string{addr}).SetAuth(auth).SetReplicaSet("rs0").SetDirect(true)
	client, err := mongo.Connect(ctx, opts)
	if err != nil {
		t.Fatal(err)
	}
	db := client.Database("sync_test_" + primitive.NewObjectID().Hex())
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := db.Drop(ctx); err != nil {
			t.Error(err)
		}
		if err := client.Disconnect(ctx); err != nil {
			t.Error(err)
		}
	})
	return db
}

func verifyHistoryPreflight(t *testing.T, repo *FileMetadataRepository, owner primitive.ObjectID) {
	t.Helper()
	row := models.FileMetadata{ID: primitive.NewObjectID(), UserID: owner, Path: "/invalid.org", Version: 1}
	if _, err := repo.collection.InsertOne(t.Context(), row); err != nil {
		t.Fatal(err)
	}
	if repo.PrepareHistory(true) == nil {
		t.Fatal("accepted live file without content hash")
	}
	if err := repo.PrepareHistory(false); err != nil {
		t.Fatal("invalid data locked out legacy mode", err)
	}
	if _, err := repo.collection.DeleteOne(t.Context(), bson.M{"_id": row.ID}); err != nil {
		t.Fatal(err)
	}
}

func seededSyncRepo(t *testing.T, owner primitive.ObjectID) *FileMetadataRepository {
	t.Helper()
	db := syncTestDatabase(t)
	repo, err := NewFileMetadataRepository(db)
	if err != nil {
		t.Fatal(err)
	}
	verifyHistoryPreflight(t, repo, owner)
	_, err = db.Collection("users").InsertOne(t.Context(), bson.M{"_id": owner, "usedSpace": 999})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = repo.Upsert(time.Now().Add(time.Minute), owner, "/a.org", "initial", 4, nil); err != nil {
		t.Fatal(err)
	}
	if err = repo.PrepareHistory(true); err != nil {
		t.Fatal(err)
	}
	if err = repo.PrepareHistory(true); err != nil {
		t.Fatal(err)
	}
	if repo.PrepareHistory(false) == nil {
		t.Fatal("legacy writes must stay disabled")
	}
	return repo
}

func TestSyncReplicaTransactions(t *testing.T) {
	owner := primitive.NewObjectID()
	repo := seededSyncRepo(t, owner)
	boot, err := repo.ChangesV2(owner, "", "", 1)
	if err != nil || len(boot.Files) != 1 || boot.Files[0].Version != 1 {
		t.Fatalf("bootstrap: %v", err)
	}
	first, err := repo.Revision(owner, "/A.org", 1)
	if err != nil || first == nil || first.ContentHash != "initial" {
		t.Fatalf("missing seed: %v", err)
	}
	foreign, err := repo.Revision(primitive.NewObjectID(), "/a.org", 1)
	if err != nil || foreign != nil {
		t.Fatal("cross-account history")
	}
	v := 1
	change := SyncMutation{Owner: owner, Generation: boot.Generation, Path: "/a.org", Expected: &v, Hash: "new", Size: 8, Limit: 7, Deadline: time.Now().Add(time.Minute)}
	if _, err = repo.CommitSync(change); !errors.Is(err, ErrSyncQuota) {
		t.Fatalf("quota: %v", err)
	}
	unchanged, err := repo.ChangesV2(owner, boot.Checkpoint, "", 1)
	if err != nil || unchanged.Checkpoint != boot.Checkpoint || len(unchanged.Files) != 0 {
		t.Fatal("failed write advanced feed")
	}
	change.Limit = 10
	raceSyncWriters(t, repo, change)
	delta, err := repo.ChangesV2(owner, boot.Checkpoint, "", 1)
	if err != nil || len(delta.Files) != 1 || delta.Files[0].Version != 2 {
		t.Fatalf("missing delta: %v", err)
	}
	verifyReset(t, repo, change, delta)
}

func raceSyncWriters(t *testing.T, repo *FileMetadataRepository, change SyncMutation) {
	t.Helper()
	results := make(chan error, 2)
	for range 2 {
		go func() { _, err := repo.CommitSync(change); results <- err }()
	}
	var success, conflict int
	for range 2 {
		var mismatch *VersionMismatchError
		err := <-results
		switch {
		case err == nil:
			success++
		case errors.As(err, &mismatch):
			conflict++
		default:
			t.Fatal(err)
		}
	}
	if success != 1 || conflict != 1 {
		t.Fatal("expected one winner")
	}
	verifyUsage(t, repo, change.Owner, 8)
}

func verifyUsage(t *testing.T, repo *FileMetadataRepository, owner primitive.ObjectID, want int64) {
	t.Helper()
	var user struct {
		Used int64 `bson:"usedSpace"`
	}
	err := repo.db.Collection("users").FindOne(t.Context(), bson.M{"_id": owner}).Decode(&user)
	if err != nil || user.Used != want {
		t.Fatalf("usage %d, want %d: %v", user.Used, want, err)
	}
}

func verifyReset(t *testing.T, repo *FileMetadataRepository, change SyncMutation, delta *FeedPage) {
	t.Helper()
	request := SyncReset{Owner: change.Owner, Generation: change.Generation}
	preview, err := repo.PreviewReset(request)
	if err != nil || preview.Count != 1 {
		t.Fatalf("preview: %v", err)
	}
	request.Token = preview.Token
	reset, err := repo.ConfirmReset(request)
	if err != nil || reset.Generation == change.Generation {
		t.Fatalf("reset: %v", err)
	}
	if _, err = repo.ConfirmReset(request); !errors.Is(err, ErrStaleSyncGeneration) {
		t.Fatal("replayed confirmation")
	}
	if _, err = repo.ChangesV2(change.Owner, delta.Checkpoint, "", 10); !errors.Is(err, ErrStaleSyncGeneration) {
		t.Fatal("stale checkpoint")
	}
	verifyUsage(t, repo, change.Owner, 0)
	for _, generation := range []string{change.Generation, ""} {
		change.Generation = generation
		if _, err = repo.CommitSync(change); !errors.Is(err, ErrStaleSyncGeneration) {
			t.Fatal("stale writer")
		}
	}
	verifyRestore(t, repo, change.Owner, reset.Generation)
}

func verifyRestore(t *testing.T, repo *FileMetadataRepository, owner primitive.ObjectID, generation string) {
	t.Helper()
	first, err := repo.Revision(owner, "/a.org", 1)
	if err != nil || first == nil {
		t.Fatal("lost retained version")
	}
	v := 3
	restored, err := repo.CommitSync(SyncMutation{Owner: owner, Path: first.Path, Generation: generation, Hash: first.ContentHash, Size: first.Size, Expected: &v, Limit: 10, Deadline: time.Now().Add(time.Minute)})
	if err != nil || restored.Version != 4 {
		t.Fatalf("restore: %v", err)
	}
	versions, err := repo.Revisions(owner, first.Path, 0, 10)
	if err != nil || len(versions) != 4 || versions[1].DeletedAt == nil || versions[3].ContentHash != "initial" {
		t.Fatal("history changed")
	}
	verifyUsage(t, repo, owner, 4)
}

func TestSyncRevisionRejectsDoubleDelete(t *testing.T) {
	old := models.FileMetadata{ID: primitive.NewObjectID(), Version: 2, Size: 4}
	version := 2
	next, delta, err := nextSyncVersion(old, SyncMutation{Delete: true, Expected: &version})
	if err != nil || next.Version != 3 || delta != -4 {
		t.Fatal("delete failed")
	}
	version++
	if _, delta, err = nextSyncVersion(*next, SyncMutation{Delete: true, Expected: &version}); err == nil || delta != 0 {
		t.Fatal("double release")
	}
}
