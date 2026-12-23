package repositories

import (
	"context"
	"errors"
	"orgnote/app/models"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
	"go.mongodb.org/mongo-driver/mongo"
)

const resetTimeout = 50 * time.Second

type SyncReset struct {
	Owner      primitive.ObjectID
	Generation string
	Token      string
}

type SyncResetResult struct {
	Generation string `json:"generation"`
	Count      int64  `json:"count"`
}

func (req SyncReset) liveFiles() bson.M {
	return bson.M{"userId": req.Owner, "deletedAt": nil}
}

func (r *FileMetadataRepository) resetTransaction(req SyncReset, run func(mongo.SessionContext, *resetHead) error) error {
	if req.Owner.IsZero() || req.Generation == "" {
		return ErrStaleSyncGeneration
	}
	ctx, cancel := context.WithTimeout(context.Background(), resetTimeout)
	defer cancel()
	return r.transact(ctx, func(sc mongo.SessionContext) error {
		var head resetHead
		filter := bson.M{"_id": req.Owner, "generation": req.Generation}
		err := r.db.Collection("sync_heads").FindOne(sc, filter).Decode(&head)
		if errors.Is(err, mongo.ErrNoDocuments) {
			return ErrStaleSyncGeneration
		}
		if err != nil {
			return err
		}
		if head.Generation != req.Generation || head.Sequence < 0 {
			return ErrStaleSyncGeneration
		}
		return run(sc, &head)
	})
}

func (r *FileMetadataRepository) PreviewReset(req SyncReset) (*SyncResetPreview, error) {
	var preview *SyncResetPreview
	err := r.resetTransaction(req, func(sc mongo.SessionContext, head *resetHead) error {
		count, err := r.collection.CountDocuments(sc, req.liveFiles())
		if err != nil {
			return err
		}
		preview = head.issuePreview(count, time.Now())
		filter := bson.M{"_id": req.Owner, "generation": req.Generation, "sequence": head.Sequence}
		update := bson.M{"$set": bson.M{"preview": head.Preview}}
		return requireMatchedWrite(r.db.Collection("sync_heads").UpdateOne(sc, filter, update))
	})
	if err != nil {
		return nil, err
	}
	return preview, nil
}

func (r *FileMetadataRepository) ConfirmReset(req SyncReset) (*SyncResetResult, error) {
	result := &SyncResetResult{Generation: primitive.NewObjectID().Hex()}
	err := r.resetTransaction(req, func(sc mongo.SessionContext, head *resetHead) error {
		if !head.accepts(req.Token, time.Now()) {
			return ErrStaleSyncGeneration
		}
		result.Count = head.Preview.Count
		batch := resetBatch{
			request: req, result: *result, sequence: head.Sequence + 1,
			at: time.Now().UTC().Truncate(time.Millisecond),
		}
		if err := r.rotateResetHead(sc, batch, head.Preview); err != nil {
			return err
		}
		if err := r.resetFiles(sc, batch); err != nil {
			return err
		}
		zero := bson.M{"$set": bson.M{"usedSpace": int64(0)}}
		return requireMatchedWrite(r.db.Collection("users").UpdateOne(sc, bson.M{"_id": req.Owner}, zero))
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

type resetBatch struct {
	request  SyncReset
	result   SyncResetResult
	sequence int64
	at       time.Time
}

func (r *FileMetadataRepository) rotateResetHead(ctx context.Context, batch resetBatch, preview resetClaims) error {
	filter := bson.M{
		"_id": batch.request.Owner, "generation": preview.Generation,
		"sequence": preview.Sequence, "preview.digest": preview.Digest,
	}
	update := bson.M{
		"$set":   bson.M{"generation": batch.result.Generation, "sequence": batch.sequence, "enforce": true},
		"$unset": bson.M{"preview": ""},
	}
	return requireMatchedWrite(r.db.Collection("sync_heads").UpdateOne(ctx, filter, update))
}

func (r *FileMetadataRepository) resetFiles(ctx context.Context, batch resetBatch) error {
	filter := batch.request.liveFiles()
	cur, err := r.collection.Find(ctx, filter)
	if err != nil {
		return err
	}
	defer cur.Close(ctx)
	var count int64
	for cur.Next(ctx) {
		var file models.FileMetadata
		if err := cur.Decode(&file); err != nil {
			return err
		}
		if err := r.retainReset(ctx, &file, batch); err != nil {
			return err
		}
		count++
	}
	if err := cur.Err(); err != nil {
		return err
	}
	if count != batch.result.Count {
		return ErrStaleSyncGeneration
	}
	return r.markResetFiles(ctx, batch)
}

func (r *FileMetadataRepository) retainReset(ctx context.Context, file *models.FileMetadata, batch resetBatch) error {
	if err := r.retain(ctx, file, batch.request.Generation); err != nil {
		return err
	}
	file.Version++
	file.DeletedAt, file.UpdatedAt = &batch.at, batch.at
	return r.retain(ctx, file, batch.result.Generation)
}

func (r *FileMetadataRepository) markResetFiles(ctx context.Context, batch resetBatch) error {
	update := bson.M{
		"$set": bson.M{"deletedAt": batch.at, "updatedAt": batch.at, "syncSequence": batch.sequence},
		"$inc": bson.M{"version": 1},
	}
	result, err := r.collection.UpdateMany(ctx, batch.request.liveFiles(), update)
	if err != nil {
		return err
	}
	if result.ModifiedCount != batch.result.Count {
		return ErrStaleSyncGeneration
	}
	return nil
}
