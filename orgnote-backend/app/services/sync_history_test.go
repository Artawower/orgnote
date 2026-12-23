package services

import (
	"bytes"
	"errors"
	"orgnote/app/infrastructure"
	"orgnote/app/models"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/bson/primitive"
)

func TestSyncHistoryVerifiesOwnerAndRevisionBeforeReading(t *testing.T) {
	owner := primitive.NewObjectID()
	now := time.Now()
	service := &SyncService{maxFileSize: 10}
	for _, tc := range []struct {
		file *models.FileMetadata
		want error
	}{
		{nil, ErrFileNotFound},
		{&models.FileMetadata{UserID: primitive.NewObjectID(), Version: 2}, ErrFileNotFound},
		{&models.FileMetadata{UserID: owner, Version: 3}, ErrFileNotFound},
		{&models.FileMetadata{UserID: owner, Version: 2, DeletedAt: &now}, ErrFileDeleted},
		{&models.FileMetadata{UserID: owner, Version: 2, Size: 11}, ErrFileTooLarge},
	} {
		data, err := service.revisionBytes(owner, 2, tc.file)
		if data != nil || !errors.Is(err, tc.want) {
			t.Fatalf("expected no bytes and %v, got %v", tc.want, err)
		}
	}
}

func TestSyncHistoryVerifiesStoredBytes(t *testing.T) {
	owner := primitive.NewObjectID()
	hash := infrastructure.ComputeHash([]byte("old"))
	file := &models.FileMetadata{UserID: owner, Version: 2, ContentHash: hash, Size: 3}
	blobs := newMockBlobStorage()
	service := &SyncService{blobStorage: blobs, maxFileSize: 10}
	for _, tc := range []struct {
		content []byte
		want    error
	}{
		{nil, ErrBlobNotFound},
		{[]byte("new"), errRevisionUnavailable},
		{[]byte("longer"), errRevisionUnavailable},
		{[]byte("old"), nil},
	} {
		blobs.blobs[owner.Hex()+"/"+hash] = tc.content
		data, err := service.revisionBytes(owner, 2, file)
		if !errors.Is(err, tc.want) || (err != nil && data != nil) || (err == nil && !bytes.Equal(data, tc.content)) {
			t.Fatalf("unexpected revision bytes or error: %v", err)
		}
	}
}
