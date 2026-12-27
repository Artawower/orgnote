package repositories

import (
	"context"
	"errors"
	"orgnote/app/models"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
	"go.mongodb.org/mongo-driver/mongo/readconcern"
	"go.mongodb.org/mongo-driver/mongo/writeconcern"
)

var (
	ErrSyncQuota               = errors.New("storage limit exceeded")
	ErrSyncStorageInconsistent = errors.New("sync storage counter inconsistent; reconcile usage before retrying")
)

type SyncMutation struct {
	Owner       primitive.ObjectID
	Generation  string
	Path        string
	Expected    *int
	Hash        string
	Size, Limit int64
	Delete      bool
	Deadline    time.Time
}

func writeContext(deadline time.Time, timeout time.Duration) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	bounded, cancelBounded := context.WithDeadline(ctx, deadline.Add(timeout))
	return bounded, func() { cancelBounded(); cancel() }
}

func (r *FileMetadataRepository) transact(ctx context.Context, run func(mongo.SessionContext) error) error {
	session, err := r.db.Client().StartSession()
	if err != nil {
		return err
	}
	defer session.EndSession(ctx)
	opts := options.Transaction().SetReadConcern(readconcern.Snapshot()).SetWriteConcern(writeconcern.Majority())
	_, err = session.WithTransaction(ctx, func(sc mongo.SessionContext) (interface{}, error) { return nil, run(sc) }, opts)
	return err
}

func (r *FileMetadataRepository) CommitSync(change SyncMutation) (*models.FileMetadata, error) {
	ctx, cancel := writeContext(change.Deadline, 20*time.Second)
	defer cancel()
	if _, err := r.SyncHead(ctx, change.Owner); err != nil {
		return nil, err
	}
	var result *models.FileMetadata
	err := r.transact(ctx, func(sc mongo.SessionContext) error {
		head, err := r.advanceOwnerSequence(sc, change)
		if err != nil {
			return err
		}
		result, err = r.publishSync(sc, head, change)
		return err
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

// The owner head serializes writes so sequence order matches commit order.
func (r *FileMetadataRepository) advanceOwnerSequence(ctx context.Context, change SyncMutation) (*SyncHead, error) {
	filter := bson.M{"_id": change.Owner, "generation": change.Generation}
	if change.Generation == "" {
		filter = bson.M{"_id": change.Owner, "enforce": bson.M{"$ne": true}}
	}
	update := bson.M{"$inc": bson.M{"sequence": int64(1)}, "$unset": bson.M{"preview": ""}}
	var head SyncHead
	err := r.db.Collection("sync_heads").FindOneAndUpdate(ctx, filter, update, options.FindOneAndUpdate().SetReturnDocument(options.After)).Decode(&head)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return nil, ErrStaleSyncGeneration
	}
	return &head, err
}

func syncIdentity(owner primitive.ObjectID, path string) bson.M {
	return bson.M{"userId": owner, "filePathLower": strings.ToLower(normalizePath(path))}
}

func (r *FileMetadataRepository) publishSync(ctx context.Context, head *SyncHead, change SyncMutation) (*models.FileMetadata, error) {
	filter := syncIdentity(change.Owner, change.Path)
	var previous models.FileMetadata
	err := r.collection.FindOne(ctx, filter).Decode(&previous)
	if err != nil && !errors.Is(err, mongo.ErrNoDocuments) {
		return nil, err
	}
	next, delta, err := nextSyncVersion(previous, change)
	if err != nil {
		return nil, err
	}
	if err = r.chargeSync(ctx, change, delta); err != nil {
		return nil, err
	}
	if !previous.ID.IsZero() {
		if err = r.retain(ctx, &previous, head.Generation); err != nil {
			return nil, err
		}
	}
	if err = r.retain(ctx, next, head.Generation); err != nil {
		return nil, err
	}
	doc := syncDocument{FileMetadata: *next, Lower: strings.ToLower(next.Path), Sequence: head.Sequence}
	if previous.ID.IsZero() {
		_, err = r.collection.InsertOne(ctx, doc)
		return next, err
	}
	return next, requireMatchedWrite(r.collection.ReplaceOne(ctx, bson.M{"_id": previous.ID, "userId": change.Owner, "version": previous.Version}, doc))
}

type syncDocument struct {
	models.FileMetadata `bson:",inline"`
	Lower               string `bson:"filePathLower"`
	Sequence            int64  `bson:"syncSequence"`
}

func nextSyncVersion(old models.FileMetadata, change SyncMutation) (*models.FileMetadata, int64, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	if old.ID.IsZero() && (change.Expected != nil || change.Delete) {
		return nil, 0, ErrVersionMismatch
	}
	if !old.ID.IsZero() && (change.Expected == nil || *change.Expected <= 0 || *change.Expected != old.Version || change.Delete && old.DeletedAt != nil) {
		return nil, 0, &VersionMismatchError{Path: old.Path, ServerVersion: old.Version, Deleted: old.DeletedAt != nil}
	}
	if old.ID.IsZero() {
		old = models.FileMetadata{ID: primitive.NewObjectID(), UserID: change.Owner, CreatedAt: now}
	}
	old.Version++
	old.UpdatedAt = now
	if change.Delete {
		old.DeletedAt = &now
		return &old, -old.Size, nil
	}
	prior := old.Size
	if old.DeletedAt != nil {
		prior = 0
	}
	old.Path, old.ContentHash, old.Size, old.DeletedAt = normalizePath(change.Path), change.Hash, change.Size, nil
	return &old, change.Size - prior, nil
}

func quotaFilter(change SyncMutation, delta int64) bson.M {
	filter := bson.M{"_id": change.Owner, "deletingAt": bson.M{"$exists": false}, "usedSpace": bson.M{"$gte": max(-delta, int64(0))}}
	if delta > 0 {
		filter["usedSpace"] = bson.M{"$gte": 0, "$lte": change.Limit - delta}
	}
	return filter
}

func (r *FileMetadataRepository) CheckCapacity(ctx context.Context, change SyncMutation, delta int64) error {
	if delta <= 0 {
		return nil
	}
	err := r.db.Collection("users").FindOne(ctx, quotaFilter(change, delta), options.FindOne().SetProjection(bson.M{"_id": 1})).Err()
	if errors.Is(err, mongo.ErrNoDocuments) {
		return ErrSyncQuota
	}
	return err
}

func (r *FileMetadataRepository) chargeSync(ctx context.Context, change SyncMutation, delta int64) error {
	result, err := r.db.Collection("users").UpdateOne(ctx, quotaFilter(change, delta), bson.M{"$inc": bson.M{"usedSpace": delta}})
	if err != nil {
		return err
	}
	if result.MatchedCount != 1 && delta <= 0 {
		return ErrSyncStorageInconsistent
	}
	if result.MatchedCount != 1 {
		return ErrSyncQuota
	}
	return nil
}

func requireMatchedWrite(result *mongo.UpdateResult, err error) error {
	if err != nil {
		return err
	}
	if result.MatchedCount != 1 {
		return ErrStaleSyncGeneration
	}
	return nil
}
