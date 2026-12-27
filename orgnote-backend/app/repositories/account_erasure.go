package repositories

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
)

var (
	ErrAccountDeleting = errors.New("account deletion in progress")
	ErrAccountErased   = errors.New("account is being erased")
)

const erasureTimeout = 2 * time.Minute

type DeletingUser struct {
	ID         primitive.ObjectID `bson:"_id"`
	DeletingAt time.Time          `bson:"deletingAt"`
}

// Partial: fenced accounts drop their identity, so only documents that still have one are indexed.
func (u *UserRepository) EnsureIdentityIndex() error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	partial := bson.M{"externalId": bson.M{"$type": "string"}, "provider": bson.M{"$type": "string"}}
	index := mongo.IndexModel{
		Keys:    bson.D{{Key: "provider", Value: 1}, {Key: "externalId", Value: 1}},
		Options: options.Index().SetUnique(true).SetPartialFilterExpression(partial).SetName("unique_identity"),
	}
	if _, err := u.collection.Indexes().CreateOne(ctx, index); err != nil {
		return fmt.Errorf("user repository: identity index: %v", err)
	}
	return nil
}

var personalFields = bson.M{
	"provider": "", "externalId": "", "email": "", "name": "", "firstName": "", "lastName": "",
	"nickName": "", "avatarUrl": "", "profileUrl": "", "token": "", "refreshToken": "",
	"tokenExpiration": "", "apiTokens": "", "authenticatedAt": "", "active": "",
}

func (u *UserRepository) MarkDeleting(userID primitive.ObjectID, token string, signedInAfter time.Time) (bool, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	filter := bson.M{
		"_id":             userID,
		"token":           token,
		"authenticatedAt": bson.M{"$gte": signedInAfter},
		"deletingAt":      bson.M{"$exists": false},
	}
	update := bson.M{"$set": bson.M{"deletingAt": time.Now()}, "$unset": personalFields}
	result, err := u.collection.UpdateOne(ctx, filter, update)
	if err != nil {
		return false, fmt.Errorf("user repository: mark deleting: %v", err)
	}
	return result.MatchedCount == 1, nil
}

func (u *UserRepository) DeletingUsers() ([]DeletingUser, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	filter := bson.M{"deletingAt": bson.M{"$exists": true}}
	cursor, err := u.collection.Find(ctx, filter, options.Find().SetProjection(bson.M{"_id": 1, "deletingAt": 1}))
	if err != nil {
		return nil, fmt.Errorf("user repository: deleting users: %v", err)
	}
	var users []DeletingUser
	if err := cursor.All(ctx, &users); err != nil {
		return nil, fmt.Errorf("user repository: deleting users: %v", err)
	}
	return users, nil
}

func (u *UserRepository) EraseDeletingUser(userID primitive.ObjectID) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	filter := bson.M{"_id": userID, "deletingAt": bson.M{"$exists": true}}
	if _, err := u.collection.DeleteOne(ctx, filter); err != nil {
		return fmt.Errorf("user repository: erase user: %v", err)
	}
	return nil
}

func ownerFilters(owner primitive.ObjectID) map[string]bson.M {
	return map[string]bson.M{
		"file_metadata":      {"userId": owner},
		revisionCollection:   {"userId": owner},
		resolutionCollection: {"_id.owner": owner},
		"sync_heads":         {"_id": owner},
	}
}

func (r *FileMetadataRepository) PurgeOwner(owner primitive.ObjectID) error {
	ctx, cancel := context.WithTimeout(context.Background(), erasureTimeout)
	defer cancel()
	for collection, filter := range ownerFilters(owner) {
		if _, err := r.db.Collection(collection).DeleteMany(ctx, filter); err != nil {
			return fmt.Errorf("file metadata repository: purge %s: %v", collection, err)
		}
	}
	return nil
}

func (r *FileMetadataRepository) OwnerHasData(owner primitive.ObjectID) (bool, error) {
	ctx, cancel := context.WithTimeout(context.Background(), erasureTimeout)
	defer cancel()
	for collection, filter := range ownerFilters(owner) {
		count, err := r.db.Collection(collection).CountDocuments(ctx, filter, options.Count().SetLimit(1))
		if err != nil {
			return false, fmt.Errorf("file metadata repository: verify %s: %v", collection, err)
		}
		if count > 0 {
			return true, nil
		}
	}
	return false, nil
}

func (u *UserRepository) IsFenced(owner primitive.ObjectID) (bool, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	filter := bson.M{"_id": owner, "deletingAt": bson.M{"$exists": false}}
	count, err := u.collection.CountDocuments(ctx, filter, options.Count().SetLimit(1))
	if err != nil {
		return true, fmt.Errorf("user repository: is fenced: %v", err)
	}
	return count == 0, nil
}

func (u *UserRepository) ActiveUserIDs(ids []primitive.ObjectID) (map[primitive.ObjectID]bool, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	filter := bson.M{"_id": bson.M{"$in": ids}, "deletingAt": bson.M{"$exists": false}}
	cursor, err := u.collection.Find(ctx, filter, options.Find().SetProjection(bson.M{"_id": 1}))
	if err != nil {
		return nil, fmt.Errorf("user repository: active users: %v", err)
	}
	var found []struct {
		ID primitive.ObjectID `bson:"_id"`
	}
	if err := cursor.All(ctx, &found); err != nil {
		return nil, fmt.Errorf("user repository: active users: %v", err)
	}
	active := make(map[primitive.ObjectID]bool, len(found))
	for _, f := range found {
		active[f.ID] = true
	}
	return active, nil
}
