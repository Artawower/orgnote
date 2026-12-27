package services

import (
	"context"
	"errors"
	"fmt"
	"orgnote/app/infrastructure"
	"orgnote/app/repositories"
	"time"

	"go.mongodb.org/mongo-driver/bson/primitive"
)

var (
	ErrWriteDeadlineExceeded = errors.New("request took too long to start writing; retry")
	ErrAccountErased         = repositories.ErrAccountErased
)

const (
	WriterBudget = 10 * time.Minute
	writerSlack  = 2 * time.Minute
	EraseDrain   = WriterBudget + infrastructure.MaxBlobUploadTimeout + writerSlack
)

func writeDeadline() time.Time {
	return time.Now().Add(WriterBudget)
}

func (s *SyncService) uploadBlob(change repositories.SyncMutation, content []byte) error {
	ctx, cancel := context.WithDeadline(context.Background(), change.Deadline.Add(infrastructure.MaxBlobUploadTimeout))
	defer cancel()
	return s.blobStorage.Upload(ctx, change.Owner.Hex(), change.Hash, content)
}

type WriteFence interface {
	IsFenced(owner primitive.ObjectID) (bool, error)
}

func (s *SyncService) UseWriteFence(fence WriteFence) {
	s.fence = fence
}

func (s *SyncService) beforeWrite(change repositories.SyncMutation) error {
	if change.Deadline.IsZero() || time.Now().After(change.Deadline) {
		return ErrWriteDeadlineExceeded
	}
	if s.fence == nil {
		return nil
	}
	fenced, err := s.fence.IsFenced(change.Owner)
	if err != nil {
		return fmt.Errorf("sync service: write fence: %w", err)
	}
	if fenced {
		return ErrAccountErased
	}
	return nil
}
