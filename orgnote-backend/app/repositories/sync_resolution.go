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

var ErrConflictClosed = errors.New("sync conflict already resolved")

const resolutionCollection = "sync_resolutions"

type ResolutionKey struct {
	Owner      primitive.ObjectID `bson:"owner"`
	Generation string             `bson:"generation"`
	ID         string             `bson:"id"`
}

type Resolution struct {
	Key      ResolutionKey `bson:"_id" json:"-"`
	Path     string        `bson:"path" json:"path"`
	Expected int           `bson:"expected" json:"expected"`
	Version  int           `bson:"version" json:"version"`
	Hash     string        `bson:"hash" json:"hash"`
}

func (r *FileMetadataRepository) Decision(ctx context.Context, key ResolutionKey) (*Resolution, error) {
	var receipt Resolution
	err := r.db.Collection(resolutionCollection).FindOne(ctx, bson.M{"_id": key}).Decode(&receipt)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &receipt, nil
}

func (r *FileMetadataRepository) ResolveConflict(id string, change SyncMutation) (*Resolution, error) {
	if change.Generation == "" || change.Expected == nil || *change.Expected < 0 || change.Delete != (change.Hash == "") {
		return nil, ErrVersionMismatch
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	var result *Resolution
	err := r.transact(ctx, func(sc mongo.SessionContext) error {
		head, err := r.SyncHead(sc, change.Owner)
		if err != nil {
			return err
		}
		if head.Generation != change.Generation {
			return ErrStaleSyncGeneration
		}
		request := Resolution{
			Key: ResolutionKey{change.Owner, change.Generation, id}, Path: change.Path,
			Expected: *change.Expected, Hash: change.Hash,
		}
		result, err = r.applyResolution(sc, request, head.Conflict(id), change)
		return err
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

func (r *FileMetadataRepository) applyResolution(ctx context.Context, request Resolution, pin *SyncConflict, change SyncMutation) (*Resolution, error) {
	current, err := r.resolutionTarget(ctx, change)
	if err != nil {
		return nil, err
	}
	previous, err := r.Decision(ctx, request.Key)
	if err != nil {
		return nil, err
	}
	request.Version = current.Version
	if previous != nil {
		if *previous != request {
			return nil, ErrVersionMismatch
		}
		return previous, nil
	}
	if current.Version != request.Expected {
		return nil, ErrVersionMismatch
	}
	if err = r.releaseConflict(ctx, change, pin); err != nil {
		return nil, err
	}
	request.Version, err = r.commitOutcome(ctx, change, current)
	if err != nil {
		return nil, err
	}
	_, err = r.db.Collection(resolutionCollection).InsertOne(ctx, request)
	return &request, err
}

func (r *FileMetadataRepository) resolutionTarget(ctx context.Context, change SyncMutation) (*models.FileMetadata, error) {
	var current models.FileMetadata
	err := r.collection.FindOne(ctx, syncIdentity(change.Owner, change.Path)).Decode(&current)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return &current, nil
	}
	if err != nil {
		return nil, err
	}
	if current.Path != change.Path {
		return nil, ErrVersionMismatch
	}
	return &current, nil
}

func (r *FileMetadataRepository) commitOutcome(ctx context.Context, change SyncMutation, current *models.FileMetadata) (int, error) {
	// A no-op decision must still serialize with simultaneous pins and remote resets.
	head, err := r.advanceOwnerSequence(ctx, change)
	if err != nil {
		return 0, err
	}
	if sameOutcome(current, change) {
		return current.Version, nil
	}
	if *change.Expected == 0 {
		change.Expected = nil
	}
	next, err := r.publishSync(ctx, head, change)
	if err != nil {
		return 0, err
	}
	return next.Version, nil
}

func sameOutcome(file *models.FileMetadata, change SyncMutation) bool {
	if file.ID.IsZero() || file.DeletedAt != nil {
		return change.Delete
	}
	return !change.Delete && file.ContentHash == change.Hash
}

func (r *FileMetadataRepository) releaseConflict(ctx context.Context, change SyncMutation, pin *SyncConflict) error {
	if pin == nil {
		return nil
	}
	if pin.Path != change.Path {
		return ErrVersionMismatch
	}
	filter := bson.M{"_id": change.Owner, "generation": change.Generation}
	remove := bson.M{"id": pin.ID, "generation": change.Generation}
	update := bson.M{"$pull": bson.M{"conflicts": remove}, "$unset": bson.M{"preview": ""}}
	if err := requireMatchedWrite(r.db.Collection("sync_heads").UpdateOne(ctx, filter, update)); err != nil {
		return err
	}
	return r.chargeSync(ctx, change, -pin.Size)
}
