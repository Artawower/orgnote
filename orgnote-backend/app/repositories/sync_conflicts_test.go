package repositories

import (
	"errors"
	"orgnote/app/models"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
)

func TestSyncReplicaConflictQuota(t *testing.T) {
	owner := primitive.NewObjectID()
	repo := seededSyncRepo(t, owner)
	head, err := repo.SyncHead(t.Context(), owner)
	if err != nil {
		t.Fatal(err)
	}
	record := SyncConflict{
		SyncConflictRef: models.SyncConflictRef{ID: "fixture", Path: "/note.org"},
		Generation:      head.Generation, Hash: "blob", Size: 3,
	}
	if _, err = repo.PinConflict(owner, record, 6, time.Now().Add(time.Minute)); !errors.Is(err, ErrSyncQuota) {
		t.Fatalf("expected quota rejection: %v", err)
	}
	verifyUsage(t, repo, owner, 4)
	for _, first := range []bool{true, false} {
		added, err := repo.PinConflict(owner, record, 7, time.Now().Add(time.Minute))
		if err != nil || added != first {
			t.Fatalf("pin: %v %v", added, err)
		}
		verifyUsage(t, repo, owner, 7)
	}
	if _, err = NewUserRepository(repo.db).ReconcileStorageUsage(); err != nil {
		t.Fatal(err)
	}
	verifyUsage(t, repo, owner, 7)
	verifyReplicatedConflict(t, repo, owner, record)
}

func verifyReplicatedConflict(t *testing.T, repo *FileMetadataRepository, owner primitive.ObjectID, record SyncConflict) {
	t.Helper()
	page, err := repo.ChangesV2(owner, "", "", 10)
	if err != nil || page.Conflicts == nil || len(*page.Conflicts) != 1 || (*page.Conflicts)[0] != record.SyncConflictRef {
		t.Fatal("missing reference", err)
	}
	other := primitive.NewObjectID()
	if _, err := repo.db.Collection("users").InsertOne(t.Context(), bson.M{"_id": other}); err != nil {
		t.Fatal(err)
	}
	foreign, err := repo.ChangesV2(other, "", "", 10)
	if err != nil || foreign.Conflicts == nil || len(*foreign.Conflicts) != 0 {
		t.Fatal("wrong owner", err)
	}
	record.Hash = "other"
	if _, err = repo.PinConflict(owner, record, 100, time.Now().Add(time.Minute)); !errors.Is(err, ErrVersionMismatch) {
		t.Fatal("changed immutable packet", err)
	}
	record.Generation = "obsolete"
	if _, err = repo.PinConflict(owner, record, 100, time.Now().Add(time.Minute)); !errors.Is(err, ErrStaleSyncGeneration) {
		t.Fatal("accepted stale generation", err)
	}
	verifyUsage(t, repo, owner, 7)
}
