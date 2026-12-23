package repositories

import (
	"errors"
	"testing"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
)

func TestChangesV2KeepsBootstrapWindowAcrossWrites(t *testing.T) {
	owner := primitive.NewObjectID()
	window := feedWindowFor(t, owner)
	first := window("", "", 0)
	legacy := make([]syncDocument, 2)
	legacy[0].ID, legacy[1].ID = primitive.NewObjectID(), primitive.NewObjectID()
	page, err := first.page(legacy, 1)
	if err != nil || page.NextCursor == nil || len(page.Files) != 1 || page.Files[0].ID != legacy[0].ID {
		t.Fatal("missing first legacy row or continuation")
	}
	next := window("", *page.NextCursor, 1)
	if next.High != 0 || next.Since != -1 || next.afterID != legacy[0].ID {
		t.Fatal("cursor must retain the original range and last emitted id")
	}
	last, err := next.page(legacy[1:], 1)
	if err != nil || last.NextCursor != nil || last.Checkpoint != page.Checkpoint || last.Generation != page.Generation {
		t.Fatal("checkpoint must stay fixed across pages")
	}
	delta := window(last.Checkpoint, "", 1)
	bounds := delta.filter()["syncSequence"].(bson.M)
	if bounds["$gt"] != int64(0) || bounds["$lte"] != int64(1) {
		t.Fatal("next poll must include the concurrent write but not the legacy rows")
	}
}

func TestChangesV2RejectsStaleAndInvalidPositions(t *testing.T) {
	owner := primitive.NewObjectID()
	window := feedWindowFor(t, owner)
	w := window("", "", 4)
	page, err := w.page(nil, 1)
	if err != nil || page.Checkpoint == "" || page.NextCursor != nil {
		t.Fatal("empty poll must still return a checkpoint")
	}
	resume, err := parseFeedWindow(owner, page.Checkpoint, "")
	if err != nil {
		t.Fatal(err)
	}
	for _, head := range []SyncHead{{Generation: "new", Sequence: 5}, {Generation: w.Generation, Sequence: 3}} {
		if _, err := resume.bind(&head); !errors.Is(err, ErrStaleSyncGeneration) {
			t.Fatal("accepted stale checkpoint")
		}
	}
	if _, err := parseFeedWindow(owner, "", page.Checkpoint); !errors.Is(err, ErrInvalidSyncCursor) {
		t.Fatal("accepted checkpoint as page cursor")
	}
}

func feedWindowFor(t *testing.T, owner primitive.ObjectID) func(string, string, int64) feedWindow {
	return func(checkpoint, cursor string, sequence int64) feedWindow {
		t.Helper()
		w, err := parseFeedWindow(owner, checkpoint, cursor)
		if err != nil {
			t.Fatal(err)
		}
		w, err = w.bind(&SyncHead{Generation: "first", Sequence: sequence})
		if err != nil {
			t.Fatal(err)
		}
		return w
	}
}
