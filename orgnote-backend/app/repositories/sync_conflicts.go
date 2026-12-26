package repositories

import (
	"context"
	"orgnote/app/models"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
	"go.mongodb.org/mongo-driver/mongo"
)

const maxConflictRecords = 256

type SyncConflict struct {
	models.SyncConflictRef `bson:",inline"`
	Generation             string `bson:"generation"`
	Hash                   string `bson:"hash"`
	Size                   int64  `bson:"size"`
}

func (h SyncHead) openConflicts() *[]models.SyncConflictRef {
	refs := make([]models.SyncConflictRef, 0, len(h.Conflicts))
	for _, record := range h.Conflicts {
		if record.Generation == h.Generation {
			refs = append(refs, record.SyncConflictRef)
		}
	}
	return &refs
}

func (h SyncHead) Conflict(id string) *SyncConflict {
	for _, record := range h.Conflicts {
		if record.Generation == h.Generation && record.ID == id {
			return &record
		}
	}
	return nil
}

func (h SyncHead) CanPin(record SyncConflict) (bool, error) {
	if record.Generation == "" || record.Generation != h.Generation {
		return false, ErrStaleSyncGeneration
	}
	if known := h.Conflict(record.ID); known != nil {
		if *known != record {
			return false, ErrVersionMismatch
		}
		return false, nil
	}
	if len(h.Conflicts) >= maxConflictRecords {
		return false, ErrSyncQuota
	}
	return true, nil
}

func (r *FileMetadataRepository) PinConflict(owner primitive.ObjectID, record SyncConflict, limit int64) (bool, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	var added bool
	err := r.transact(ctx, func(sc mongo.SessionContext) error {
		head, err := r.SyncHead(sc, owner)
		if err != nil {
			return err
		}
		key := ResolutionKey{owner, record.Generation, record.ID}
		decision, err := r.Decision(sc, key)
		if err != nil {
			return err
		}
		if decision != nil {
			return ErrConflictClosed
		}
		added, err = head.CanPin(record)
		if err != nil || !added {
			return err
		}
		change := SyncMutation{Owner: owner, Limit: limit}
		if err = r.chargeSync(sc, change, record.Size); err != nil {
			return err
		}
		filter := bson.M{"_id": owner, "generation": record.Generation}
		update := bson.M{"$push": bson.M{"conflicts": record}, "$unset": bson.M{"preview": ""}}
		return requireMatchedWrite(r.db.Collection("sync_heads").UpdateOne(sc, filter, update))
	})
	return added, err
}

func storageUsagePipeline(owner primitive.ObjectID) mongo.Pipeline {
	files, heads := bson.M{"deletedAt": nil}, bson.M{}
	if !owner.IsZero() {
		files["userId"] = owner
		heads["_id"] = owner
	}
	pinned := mongo.Pipeline{
		{{Key: "$match", Value: heads}},
		{{Key: "$unwind", Value: "$conflicts"}},
		{{Key: "$match", Value: bson.M{"$expr": bson.M{"$eq": bson.A{"$generation", "$conflicts.generation"}}}}},
		{{Key: "$project", Value: bson.M{"userId": "$_id", "fileSize": "$conflicts.size"}}},
	}
	return mongo.Pipeline{
		{{Key: "$match", Value: files}},
		{{Key: "$unionWith", Value: bson.M{"coll": "sync_heads", "pipeline": pinned}}},
		{{Key: "$group", Value: bson.M{"_id": "$userId", "totalSize": bson.M{"$sum": "$fileSize"}}}},
	}
}
