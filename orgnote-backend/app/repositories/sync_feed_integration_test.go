package repositories

import (
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/bson/primitive"
)

func TestSyncReplicaWriteBetweenPages(t *testing.T) {
	owner := primitive.NewObjectID()
	repo := seededSyncRepo(t, owner)
	change := SyncMutation{Owner: owner, Path: "/b.org", Hash: "before", Size: 6, Limit: 100, Deadline: time.Now().Add(time.Minute)}
	second, err := repo.CommitSync(change)
	if err != nil {
		t.Fatal(err)
	}
	first, err := repo.ChangesV2(owner, "", "", 1)
	if err != nil || first.NextCursor == nil || len(first.Files) != 1 || first.Files[0].Path != "/a.org" {
		t.Fatalf("expected the seed file and a continuation: %v", err)
	}
	change.Expected, change.Generation, change.Hash = &second.Version, first.Generation, "after"
	if _, err = repo.CommitSync(change); err != nil {
		t.Fatal(err)
	}
	last, err := repo.ChangesV2(owner, "", *first.NextCursor, 1)
	if err != nil || last.NextCursor != nil || last.Checkpoint != first.Checkpoint || len(last.Files) != 0 {
		t.Fatalf("updated row escaped the original page window: %v", err)
	}
	delta, err := repo.ChangesV2(owner, last.Checkpoint, "", 1)
	if err != nil || len(delta.Files) != 1 || delta.Files[0].ID != second.ID || delta.Files[0].ContentHash != "after" {
		t.Fatalf("next checkpoint missed the concurrent update: %v", err)
	}
}
