package repositories

import (
	"errors"
	"testing"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/integration/mtest"
)

func TestResetRejectsMissingOwnerOrGenerationBeforeStorage(t *testing.T) {
	repo := FileMetadataRepository{}
	for _, request := range []SyncReset{{Generation: "current"}, {Owner: primitive.NewObjectID()}} {
		if _, err := repo.PreviewReset(request); !errors.Is(err, ErrStaleSyncGeneration) {
			t.Fatal("preview accepted incomplete identity")
		}
		if _, err := repo.ConfirmReset(request); !errors.Is(err, ErrStaleSyncGeneration) {
			t.Fatal("confirmation accepted incomplete identity")
		}
	}
}

func TestResetRejectsChangedLiveCountBeforeBulkUpdate(t *testing.T) {
	mt := mtest.New(t, mtest.NewOptions().ClientType(mtest.Mock))
	mt.Run("live file missing", func(mt *mtest.T) {
		repo := FileMetadataRepository{collection: mt.Coll}
		owner := primitive.NewObjectID()
		batch := resetBatch{request: SyncReset{Owner: owner}, result: SyncResetResult{Count: 1}}
		mt.AddMockResponses(mtest.CreateCursorResponse(0, mt.DB.Name()+"."+mt.Coll.Name(), mtest.FirstBatch))
		if !errors.Is(repo.resetFiles(t.Context(), batch), ErrStaleSyncGeneration) {
			mt.Fatal("changed count must abort reset")
		}
		filter := mt.GetStartedEvent().Command.Lookup("filter").Document()
		if filter.Lookup("userId").ObjectID() != owner || filter.Lookup("deletedAt").Type != bson.TypeNull {
			mt.Fatal("reset must only read this owner's live files")
		}
		if mt.GetStartedEvent() != nil {
			mt.Fatal("unexpected write after count mismatch")
		}
	})
}

func TestResetRequiresMatchedHeadAndQuotaWrites(t *testing.T) {
	if !errors.Is(requireMatchedWrite(&mongo.UpdateResult{}, nil), ErrStaleSyncGeneration) {
		t.Fatal("unmatched update must abort reset")
	}
	if err := requireMatchedWrite(nil, mongo.ErrClientDisconnected); !errors.Is(err, mongo.ErrClientDisconnected) {
		t.Fatal("storage failure must abort reset")
	}
	if err := requireMatchedWrite(&mongo.UpdateResult{MatchedCount: 1}, nil); err != nil {
		t.Fatal("an already-zero quota is valid")
	}
}
