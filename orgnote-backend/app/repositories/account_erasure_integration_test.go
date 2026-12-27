package repositories

import (
	"errors"
	"orgnote/app/models"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
)

func TestSyncReplicaDelayedRequestCannotRecreateStateAfterPurge(t *testing.T) {
	owner := primitive.NewObjectID()
	repo := seededSyncRepo(t, owner)
	users := NewUserRepository(repo.db)
	now := time.Now()
	_, err := repo.db.Collection("users").UpdateOne(t.Context(), bson.M{"_id": owner},
		bson.M{"$set": bson.M{"token": "live", "authenticatedAt": now}})
	if err != nil {
		t.Fatal(err)
	}
	if fenced, err := users.MarkDeleting(owner, "live", now.Add(-time.Minute)); err != nil || !fenced {
		t.Fatalf("expected the account fenced: %v", err)
	}
	if err := repo.PurgeOwner(owner); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.ChangesV2(owner, "", "", 10); !errors.Is(err, ErrAccountErased) {
		t.Fatalf("expected the fence, got %v", err)
	}
	if _, err := repo.SyncHead(t.Context(), owner); !errors.Is(err, ErrAccountErased) {
		t.Fatalf("expected the fence, got %v", err)
	}
	if left, err := repo.OwnerHasData(owner); err != nil || left {
		t.Fatalf("sync state reappeared after the purge: %v", err)
	}
	if err := users.EraseDeletingUser(owner); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.SyncHead(t.Context(), owner); !errors.Is(err, ErrAccountErased) {
		t.Fatalf("a removed account must not get a head, got %v", err)
	}
}

func TestSyncReplicaFirstSyncCreatesAHeadForALiveAccount(t *testing.T) {
	owner := primitive.NewObjectID()
	repo := seededSyncRepo(t, owner)
	fresh := primitive.NewObjectID()
	if _, err := repo.db.Collection("users").InsertOne(t.Context(), bson.M{"_id": fresh}); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.ChangesV2(fresh, "", "", 10); err != nil {
		t.Fatalf("first sync of a live account must work: %v", err)
	}
}

func TestSyncReplicaSignInDuringErasureCreatesAFreshEmptyAccount(t *testing.T) {
	owner := primitive.NewObjectID()
	repo := seededSyncRepo(t, owner)
	users := NewUserRepository(repo.db)
	if err := users.EnsureIdentityIndex(); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	_, err := repo.db.Collection("users").UpdateOne(t.Context(), bson.M{"_id": owner}, bson.M{"$set": bson.M{
		"provider": "github", "externalId": "fixture-identity", "token": "live", "authenticatedAt": now,
	}})
	if err != nil {
		t.Fatal(err)
	}
	if fenced, err := users.MarkDeleting(owner, "live", now.Add(-time.Minute)); err != nil || !fenced {
		t.Fatalf("expected the account fenced: %v", err)
	}

	fresh, err := users.CreateOrGet(models.User{Provider: "github", ExternalID: "fixture-identity", Token: "new-sign-in"})
	if err != nil {
		t.Fatal(err)
	}
	if fresh.ID == owner {
		t.Fatal("a sign-in during erasure must not reattach the erased account")
	}
	page, err := repo.ChangesV2(fresh.ID, "", "", 10)
	if err != nil || len(page.Files) != 0 {
		t.Fatalf("the fresh account must not see the old notes: %v", err)
	}
	if _, err := repo.ChangesV2(owner, "", "", 10); err != nil && !errors.Is(err, ErrAccountErased) {
		t.Fatal(err)
	}
	deleting, err := users.DeletingUsers()
	if err != nil || len(deleting) != 1 || deleting[0].ID != owner {
		t.Fatalf("the old account must stay fenced for its purge: %v", err)
	}
}
