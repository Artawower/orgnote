package repositories

import (
	"errors"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
	"go.mongodb.org/mongo-driver/mongo/integration/mtest"
)

func TestFileMetadataConcurrentCreateReturnsWinnerVersion(t *testing.T) {
	mt := mtest.New(t, mtest.NewOptions().ClientType(mtest.Mock))
	mt.Run("duplicate path", func(mt *mtest.T) {
		repo := FileMetadataRepository{collection: mt.Coll}
		mt.AddMockResponses(
			mtest.CreateWriteErrorsResponse(mtest.WriteError{Code: 11000, Message: "duplicate key"}),
			mtest.CreateCursorResponse(0, mt.DB.Name()+"."+mt.Coll.Name(), mtest.FirstBatch,
				bson.D{{Key: "filePath", Value: "/note.org"}, {Key: "version", Value: 1}}),
		)
		_, err := repo.Upsert(time.Now().Add(time.Minute), primitive.NewObjectID(), "/note.org", "hash", 4, nil)
		var conflict *VersionMismatchError
		if !errors.As(err, &conflict) || conflict.ServerVersion != 1 || conflict.Path != "/note.org" {
			mt.Fatalf("expected winning version, got %v", err)
		}
	})
}

func TestFileMetadataStaleUpdateCannotCreateMissingPath(t *testing.T) {
	mt := mtest.New(t, mtest.NewOptions().ClientType(mtest.Mock))
	mt.Run("missing path", func(mt *mtest.T) {
		repo := FileMetadataRepository{collection: mt.Coll}
		mt.AddMockResponses(
			mtest.CreateSuccessResponse(bson.E{Key: "value", Value: nil}),
			mtest.CreateCursorResponse(0, mt.DB.Name()+"."+mt.Coll.Name(), mtest.FirstBatch),
		)
		version := 3
		_, err := repo.Upsert(time.Now().Add(time.Minute), primitive.NewObjectID(), "/note.org", "hash", 4, &version)
		if !errors.Is(err, ErrVersionMismatch) {
			mt.Fatalf("expected conflict, got %v", err)
		}
		cmd := mt.GetStartedEvent().Command
		if cmd.Lookup("query", "version").AsInt64() != 3 || cmd.Lookup("upsert").Type != 0 {
			mt.Fatal("expected conditional update without upsert")
		}
	})
}

func TestFileMetadataConcurrentDeleteChecksLiveVersion(t *testing.T) {
	mt := mtest.New(t, mtest.NewOptions().ClientType(mtest.Mock))
	mt.Run("already deleted", func(mt *mtest.T) {
		repo := FileMetadataRepository{collection: mt.Coll}
		mt.AddMockResponses(
			mtest.CreateSuccessResponse(bson.E{Key: "value", Value: nil}),
			mtest.CreateCursorResponse(0, mt.DB.Name()+"."+mt.Coll.Name(), mtest.FirstBatch,
				bson.D{{Key: "version", Value: 4}, {Key: "deletedAt", Value: primitive.DateTime(1234)}}),
		)
		version := 3
		_, err := repo.SoftDeleteByPath(primitive.NewObjectID(), "/note.org", &version)
		var conflict *VersionMismatchError
		if !errors.As(err, &conflict) || !conflict.Deleted || conflict.ServerVersion != 4 {
			mt.Fatalf("expected tombstone conflict, got %v", err)
		}
		query := mt.GetStartedEvent().Command.Lookup("query").Document()
		if query.Lookup("version").AsInt64() != 3 || query.Lookup("deletedAt").Type != bson.TypeNull {
			mt.Fatal("delete must match both version and live status")
		}
	})
}

func TestGetChangesRejectsInvalidCursorBeforeReading(t *testing.T) {
	repo := FileMetadataRepository{}
	cursor := "not-a-cursor"
	_, err := repo.GetChanges(primitive.NewObjectID(), time.Time{}, 10, &cursor)
	if !errors.Is(err, ErrInvalidSyncCursor) {
		t.Fatalf("expected invalid cursor, got %v", err)
	}
}
