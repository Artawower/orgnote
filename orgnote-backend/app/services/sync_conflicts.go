package services

import (
	"context"
	"orgnote/app/infrastructure"
	"orgnote/app/repositories"
	"time"

	"go.mongodb.org/mongo-driver/bson/primitive"
)

type ConflictUpload struct {
	Owner  primitive.ObjectID
	Record repositories.SyncConflict
	Limit  int64
	Socket string
}

func (s *SyncService) UploadConflict(req ConflictUpload, content []byte) error {
	if req.Limit <= 0 {
		return ErrNoStorageQuota
	}
	record := req.Record
	record.Size = int64(len(content))
	if record.Size > s.maxFileSize {
		return ErrFileTooLarge
	}
	record.Hash = infrastructure.ComputeHash(content)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	head, err := s.history.SyncHead(ctx, req.Owner)
	if err != nil {
		return err
	}
	decision, err := s.history.Decision(ctx, repositories.ResolutionKey{Owner: req.Owner, Generation: record.Generation, ID: record.ID})
	if err != nil {
		return err
	}
	if decision != nil {
		return repositories.ErrConflictClosed
	}
	if add, err := head.CanPin(record); err != nil || !add {
		return err
	}
	change := repositories.SyncMutation{
		Owner: req.Owner, Hash: record.Hash, Limit: req.Limit, Generation: record.Generation, Deadline: writeDeadline(),
	}
	if err := s.preflightUpload(change, record.Size); err != nil {
		return err
	}
	if err := s.stageSyncBlob(change, content); err != nil {
		return err
	}
	if err := s.beforeWrite(change); err != nil {
		return err
	}
	added, err := s.history.PinConflict(req.Owner, record, req.Limit, change.Deadline)
	if err == nil && added {
		s.notificationService.NotifySync(req.Owner.Hex(), req.Socket)
	}
	return err
}

func (s *SyncService) DownloadConflict(owner primitive.ObjectID, generation, id string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	head, err := s.history.SyncHead(ctx, owner)
	if err != nil {
		return nil, err
	}
	if generation != head.Generation {
		return nil, ErrStaleSyncGeneration
	}
	record := head.Conflict(id)
	if record == nil {
		return nil, ErrFileNotFound
	}
	return s.verifiedBlob(owner, record.Hash, record.Size)
}
