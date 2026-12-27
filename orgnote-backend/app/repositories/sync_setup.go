package repositories

import (
	"context"
	"errors"
	"orgnote/app/models"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
)

var (
	ErrSyncHistoryInitialized      = errors.New("sync history already initialized; refusing legacy writes")
	ErrSyncHistoryConcurrentChange = errors.New("concurrent change during history initialization")
)

func (r *FileMetadataRepository) PrepareHistory(enabled bool) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()
	settings := r.db.Collection("sync_settings")
	key := bson.M{"_id": "history-v1"}
	var state struct {
		Ready bool `bson:"ready"`
	}
	err := settings.FindOne(ctx, key).Decode(&state)
	missing := errors.Is(err, mongo.ErrNoDocuments)
	if err != nil && !missing {
		return err
	}
	if !enabled && !missing {
		return ErrSyncHistoryInitialized
	}
	if !enabled {
		return nil
	}
	if missing {
		if err = r.validateLegacyRevisions(ctx); err != nil {
			return err
		}
	}
	return r.initializeHistory(ctx, state.Ready)
}

func (r *FileMetadataRepository) validateLegacyRevisions(ctx context.Context) error {
	cur, err := r.collection.Find(ctx, bson.M{})
	if err != nil {
		return err
	}
	defer cur.Close(ctx)
	for cur.Next(ctx) {
		var file models.FileMetadata
		if err = cur.Decode(&file); err != nil {
			return err
		}
		if err = validateRevision(&file); err != nil {
			return err
		}
	}
	return cur.Err()
}

func (r *FileMetadataRepository) initializeHistory(ctx context.Context, ready bool) error {
	settings := r.db.Collection("sync_settings")
	key := bson.M{"_id": "history-v1"}
	err := r.transact(ctx, func(sc mongo.SessionContext) error {
		_, e := settings.UpdateOne(sc, key, bson.M{"$setOnInsert": bson.M{"ready": false}}, options.Update().SetUpsert(true))
		return e
	})
	if err != nil {
		return err
	}
	if ready {
		return nil
	}
	if err = r.indexHistory(ctx); err != nil {
		return err
	}
	if err = r.seedHistory(ctx); err != nil {
		return err
	}
	if _, err = NewUserRepository(r.db).ReconcileStorageUsage(); err != nil {
		return err
	}
	_, err = settings.UpdateOne(ctx, key, bson.M{"$set": bson.M{"ready": true}})
	return err
}

func (r *FileMetadataRepository) indexHistory(ctx context.Context) error {
	_, err := r.collection.Indexes().CreateOne(ctx, mongo.IndexModel{Keys: bson.D{{Key: "userId", Value: 1}, {Key: "syncSequence", Value: 1}, {Key: "_id", Value: 1}}})
	if err != nil {
		return err
	}
	_, err = r.db.Collection(revisionCollection).Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "userId", Value: 1}, {Key: "filePathLower", Value: 1}, {Key: "version", Value: -1}}, Options: options.Index().SetUnique(true)},
		{Keys: bson.D{{Key: "userId", Value: 1}, {Key: "file.contentHash", Value: 1}}},
	})
	return err
}

func (r *FileMetadataRepository) seedHistory(ctx context.Context) error {
	missing := bson.M{"syncSequence": bson.M{"$exists": false}}
	cur, err := r.collection.Find(ctx, missing)
	if err != nil {
		return err
	}
	defer cur.Close(ctx)
	for cur.Next(ctx) {
		var file models.FileMetadata
		if err = cur.Decode(&file); err != nil {
			return err
		}
		head, err := r.seedSyncHead(ctx, file.UserID)
		if err != nil {
			return err
		}
		if err = r.retain(ctx, &file, head.Generation); err != nil {
			return err
		}
		filter := bson.M{"_id": file.ID, "version": file.Version}
		result, err := r.collection.UpdateOne(ctx, filter, bson.M{"$set": bson.M{"syncSequence": int64(0)}})
		if err != nil {
			return err
		}
		if result.MatchedCount != 1 {
			return ErrSyncHistoryConcurrentChange
		}
	}
	return cur.Err()
}

func (r *FileMetadataRepository) RetainedHashes(ctx context.Context, owner primitive.ObjectID) ([]string, error) {
	values, err := r.db.Collection(revisionCollection).Distinct(ctx, "file.contentHash", bson.M{"userId": owner})
	if err != nil {
		return nil, err
	}
	hashes := make([]string, 0, len(values))
	for _, value := range values {
		if hash, ok := value.(string); ok {
			hashes = append(hashes, hash)
		}
	}
	head, err := r.SyncHead(ctx, owner)
	if err != nil {
		return nil, err
	}
	for _, record := range head.Conflicts {
		hashes = append(hashes, record.Hash)
	}
	return hashes, nil
}
