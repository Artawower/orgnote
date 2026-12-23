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

const revisionCollection = "sync_revisions"

type revisionDocument struct {
	File       models.FileMetadata `bson:"file"`
	Generation string              `bson:"generation"`
}

// Versions never restart: even a reset creates a higher-version tombstone.
func validateRevision(file *models.FileMetadata) error {
	if file.UserID.IsZero() || file.Path == "" || file.Version <= 0 || file.ID.IsZero() || (file.DeletedAt == nil && file.ContentHash == "") {
		return errors.New("cannot retain unverified file metadata")
	}
	return nil
}

func (r *FileMetadataRepository) retain(ctx context.Context, file *models.FileMetadata, generation string) error {
	if err := validateRevision(file); err != nil {
		return err
	}
	key := syncIdentity(file.UserID, file.Path)
	key["version"] = file.Version
	update := bson.M{"$setOnInsert": revisionDocument{File: *file, Generation: generation}}
	_, err := r.db.Collection(revisionCollection).UpdateOne(ctx, key, update, options.Update().SetUpsert(true))
	return err
}

func (r *FileMetadataRepository) Revision(owner primitive.ObjectID, path string, version int) (*models.FileMetadata, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	key := syncIdentity(owner, path)
	key["version"] = version
	var doc revisionDocument
	err := r.db.Collection(revisionCollection).FindOne(ctx, key).Decode(&doc)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &doc.File, nil
}

func (r *FileMetadataRepository) Revisions(owner primitive.ObjectID, path string, before, limit int) ([]models.FileMetadata, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	key := syncIdentity(owner, path)
	if before > 0 {
		key["version"] = bson.M{"$lt": before}
	}
	opts := options.Find().SetSort(bson.D{{Key: "version", Value: -1}}).SetLimit(int64(limit))
	cur, err := r.db.Collection(revisionCollection).Find(ctx, key, opts)
	if err != nil {
		return nil, err
	}
	var docs []revisionDocument
	if err = cur.All(ctx, &docs); err != nil {
		return nil, err
	}
	files := make([]models.FileMetadata, len(docs))
	for i, doc := range docs {
		files[i] = doc.File
	}
	return files, nil
}
