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

var ErrStaleSyncGeneration = errors.New("stale sync generation")

type SyncHead struct {
	Conflicts  []SyncConflict `bson:"conflicts,omitempty"`
	Generation string         `bson:"generation"`
	Sequence   int64          `bson:"sequence"`
	Enforce    bool           `bson:"enforce"`
}

type FeedPage struct {
	Conflicts      *[]models.SyncConflictRef
	ReviewRequired bool
	Files          []models.FileMetadata
	NextCursor     *string
	Generation     string
	Checkpoint     string
}

func (r *FileMetadataRepository) SyncHead(ctx context.Context, owner primitive.ObjectID) (*SyncHead, error) {
	return r.syncHead(ctx, owner, r.requireLiveOwner)
}

// Seeding migrates rows that already exist, including legacy orphans, so it skips the owner check.
func (r *FileMetadataRepository) seedSyncHead(ctx context.Context, owner primitive.ObjectID) (*SyncHead, error) {
	return r.syncHead(ctx, owner, func(primitive.ObjectID) error { return nil })
}

func (r *FileMetadataRepository) requireLiveOwner(owner primitive.ObjectID) error {
	fenced, err := NewUserRepository(r.db).IsFenced(owner)
	if err != nil {
		return err
	}
	if fenced {
		return ErrAccountErased
	}
	return nil
}

func (r *FileMetadataRepository) syncHead(ctx context.Context, owner primitive.ObjectID, beforeCreate func(primitive.ObjectID) error) (*SyncHead, error) {
	heads := r.db.Collection("sync_heads")
	var head SyncHead
	err := heads.FindOne(ctx, bson.M{"_id": owner}).Decode(&head)
	if errors.Is(err, mongo.ErrNoDocuments) {
		if err = beforeCreate(owner); err != nil {
			return nil, err
		}
		initial := SyncHead{Generation: primitive.NewObjectID().Hex()}
		opts := options.FindOneAndUpdate().SetUpsert(true).SetReturnDocument(options.After)
		err = heads.FindOneAndUpdate(ctx, bson.M{"_id": owner}, bson.M{"$setOnInsert": initial}, opts).Decode(&head)
	}
	if err != nil {
		return nil, err
	}
	if head.Generation == "" || head.Sequence < 0 {
		return nil, ErrStaleSyncGeneration
	}
	return &head, nil
}

func (r *FileMetadataRepository) ChangesV2(owner primitive.ObjectID, checkpoint, cursor string, limit int) (*FeedPage, error) {
	if limit <= 0 {
		return nil, ErrInvalidSyncCursor
	}
	window, err := parseFeedWindow(owner, checkpoint, cursor)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var page *FeedPage
	err = r.transact(ctx, func(sc mongo.SessionContext) error {
		head, err := r.SyncHead(sc, owner)
		if err != nil {
			return err
		}
		round, err := window.bind(head)
		if err != nil {
			return err
		}
		page, err = r.readFeed(sc, round, limit)
		if err == nil {
			page.ReviewRequired = head.Enforce
			if cursor == "" {
				page.Conflicts = head.openConflicts()
			}
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	return page, nil
}

type feedWindow struct {
	owner   primitive.ObjectID
	afterID primitive.ObjectID
	feedToken
}

func parseFeedWindow(owner primitive.ObjectID, checkpoint, cursor string) (feedWindow, error) {
	const beforeFirstSequence = -1
	w := feedWindow{owner: owner, feedToken: feedToken{Since: beforeFirstSequence}}
	if checkpoint != "" {
		token, ok := decodeFeedToken(owner.Hex(), checkpoint)
		if !ok || !token.isCheckpoint() {
			return w, ErrInvalidSyncCursor
		}
		w.Generation, w.Since = token.Generation, token.High
	}
	if cursor == "" {
		return w, nil
	}
	token, ok := decodeFeedToken(owner.Hex(), cursor)
	id, err := primitive.ObjectIDFromHex(token.ID)
	if !ok || err != nil || !token.continues(w.Since) {
		return w, ErrInvalidSyncCursor
	}
	if w.Generation != "" && token.Generation != w.Generation {
		return w, ErrStaleSyncGeneration
	}
	w.feedToken, w.afterID = token, id
	return w, nil
}

func (w feedWindow) bind(head *SyncHead) (feedWindow, error) {
	if w.Generation != "" && w.Generation != head.Generation {
		return w, ErrStaleSyncGeneration
	}
	if w.High > head.Sequence || w.Since > head.Sequence {
		return w, ErrStaleSyncGeneration
	}
	if w.ID == "" {
		w.Generation, w.High = head.Generation, head.Sequence
	}
	return w, nil
}

func (w feedWindow) filter() bson.M {
	filter := bson.M{"userId": w.owner, "syncSequence": bson.M{"$gt": w.Since, "$lte": w.High}}
	if w.ID != "" {
		filter["$or"] = []bson.M{
			{"syncSequence": bson.M{"$gt": w.After}},
			{"syncSequence": w.After, "_id": bson.M{"$gt": w.afterID}},
		}
	}
	return filter
}

func (r *FileMetadataRepository) readFeed(ctx context.Context, w feedWindow, limit int) (*FeedPage, error) {
	sort := bson.D{{Key: "syncSequence", Value: 1}, {Key: "_id", Value: 1}}
	opts := options.Find().SetSort(sort).SetLimit(int64(limit) + 1)
	cur, err := r.collection.Find(ctx, w.filter(), opts)
	if err != nil {
		return nil, err
	}
	var docs []syncDocument
	if err := cur.All(ctx, &docs); err != nil {
		return nil, err
	}
	return w.page(docs, limit)
}

func (w feedWindow) page(docs []syncDocument, limit int) (*FeedPage, error) {
	checkpoint, err := (feedToken{Generation: w.Generation, High: w.High}).encode(w.owner.Hex())
	if err != nil {
		return nil, err
	}
	page := &FeedPage{Generation: w.Generation, Checkpoint: checkpoint}
	if len(docs) > limit {
		docs = docs[:limit]
		last := docs[limit-1]
		w.After, w.ID = last.Sequence, last.ID.Hex()
		cursor, err := w.encode(w.owner.Hex())
		if err != nil {
			return nil, err
		}
		page.NextCursor = &cursor
	}
	page.Files = make([]models.FileMetadata, len(docs))
	for i, doc := range docs {
		page.Files[i] = doc.FileMetadata
	}
	return page, nil
}
