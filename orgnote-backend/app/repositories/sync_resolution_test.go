package repositories

import (
	"errors"
	"orgnote/app/models"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/bson/primitive"
)

func resolutionFixture(t *testing.T) (*FileMetadataRepository, SyncMutation) {
	t.Helper()
	owner := primitive.NewObjectID()
	repo := seededSyncRepo(t, owner)
	head, err := repo.SyncHead(t.Context(), owner)
	if err != nil {
		t.Fatal(err)
	}
	version := 1
	return repo, SyncMutation{Owner: owner, Generation: head.Generation, Path: "/a.org", Expected: &version, Limit: 7, Hash: "winner", Size: 7, Deadline: time.Now().Add(time.Minute)}
}

func TestSyncResolutionRace(t *testing.T) {
	repo, change := resolutionFixture(t)
	pin := SyncConflict{SyncConflictRef: models.SyncConflictRef{ID: "id", Path: change.Path}, Generation: change.Generation, Hash: "blob", Size: 3}
	if _, err := repo.PinConflict(change.Owner, pin, 7, time.Now().Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	results := make(chan error, 2)
	for _, hash := range []string{"one", "two"} {
		c := change
		c.Hash = hash
		go func() { _, err := repo.ResolveConflict("id", c); results <- err }()
	}
	a, b := <-results, <-results
	if a != nil {
		a, b = b, a
	}
	if a != nil || !errors.Is(b, ErrVersionMismatch) {
		t.Fatalf("race: %v %v", a, b)
	}
	verifyUsage(t, repo, change.Owner, 7)
	if _, err := repo.PinConflict(change.Owner, pin, 7, time.Now().Add(time.Minute)); !errors.Is(err, ErrConflictClosed) {
		t.Fatalf("reopened: %v", err)
	}
}

func TestSyncResolutionWithoutPin(t *testing.T) {
	repo, change := resolutionFixture(t)
	for range 2 {
		receipt, err := repo.ResolveConflict("id", change)
		if err != nil || receipt.Version != 2 {
			t.Fatalf("retry: %v %v", receipt, err)
		}
	}
	change.Hash = "loser"
	if _, err := repo.ResolveConflict("id", change); !errors.Is(err, ErrVersionMismatch) {
		t.Fatalf("overwrite: %v", err)
	}
	change.Path = "/new.org"
	*change.Expected = 0
	change.Limit = 14
	receipt, err := repo.ResolveConflict("missing", change)
	if err != nil || receipt.Version != 1 {
		t.Fatalf("create: %v %v", receipt, err)
	}
	verifyUsage(t, repo, change.Owner, 14)
}

func TestSyncReplicaResolutionAcceptsADecomposedSpellingOfTheSamePath(t *testing.T) {
	repo, change := resolutionFixture(t)
	change.Path = "/caf\u00e9.org"
	change.Limit = 14
	*change.Expected = 0
	if _, err := repo.ResolveConflict("create", change); err != nil {
		t.Fatal(err)
	}
	change.Path = "/café.org"
	*change.Expected = 1
	receipt, err := repo.ResolveConflict("decomposed", change)
	if err != nil || receipt.Version != 1 {
		t.Fatalf("decomposed spelling: %v %v", receipt, err)
	}
	change.Path = "/CAF\u00c9.org"
	if _, err := repo.ResolveConflict("case", change); !errors.Is(err, ErrVersionMismatch) {
		t.Fatalf("case must stay significant: %v", err)
	}
}

func TestSamePathTreatsNormalizationButNotCaseAsEqual(t *testing.T) {
	if !SamePath("/café.org", "/café.org") || SamePath("/a.org", "/A.org") {
		t.Fatal("SamePath")
	}
}
