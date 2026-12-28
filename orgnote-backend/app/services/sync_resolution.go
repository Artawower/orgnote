package services

import (
	"context"
	"orgnote/app/infrastructure"
	"orgnote/app/repositories"
	"time"
)

func (s *SyncService) ConflictDecision(key repositories.ResolutionKey) (*repositories.Resolution, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	head, err := s.history.SyncHead(ctx, key.Owner)
	if err != nil {
		return nil, err
	}
	if head.Generation != key.Generation {
		return nil, ErrStaleSyncGeneration
	}
	return s.history.Decision(ctx, key)
}

type ConflictResolution struct {
	ID     string
	Change repositories.SyncMutation
	Socket string
}

func (s *SyncService) ResolveConflict(req ConflictResolution, content []byte) (*repositories.Resolution, error) {
	change := req.Change
	change.Deadline = writeDeadline()
	if change.Limit <= 0 {
		return nil, ErrNoStorageQuota
	}
	change.Size = int64(len(content))
	if change.Size > s.maxFileSize {
		return nil, ErrFileTooLarge
	}
	if change.Delete && change.Size != 0 || !change.Delete && change.Hash != infrastructure.ComputeHash(content) {
		return nil, ErrHashMismatch
	}
	pin, err := s.resolutionPin(req.ID, change)
	if err != nil {
		return nil, err
	}
	if !change.Delete {
		if err := s.prepareResolution(change, pin, content); err != nil {
			return nil, err
		}
	}
	if err := s.beforeWrite(change); err != nil {
		return nil, err
	}
	receipt, err := s.history.ResolveConflict(req.ID, change)
	if err == nil {
		s.notificationService.NotifySync(change.Owner.Hex(), req.Socket)
	}
	return receipt, err
}

func (s *SyncService) resolutionPin(id string, change repositories.SyncMutation) (*repositories.SyncConflict, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	head, err := s.history.SyncHead(ctx, change.Owner)
	if err != nil {
		return nil, err
	}
	if head.Generation != change.Generation {
		return nil, ErrStaleSyncGeneration
	}
	pin := head.Conflict(id)
	if pin != nil && pin.Path != change.Path {
		return nil, ErrVersionMismatch
	}
	return pin, nil
}

func (s *SyncService) prepareResolution(change repositories.SyncMutation, pin *repositories.SyncConflict, content []byte) error {
	current, err := s.fileMetadataRepo.GetByPath(change.Owner, change.Path)
	if err != nil {
		return err
	}
	if current != nil && !repositories.SamePath(current.Path, change.Path) {
		return ErrVersionMismatch
	}
	if current != nil && current.DeletedAt == nil && current.ContentHash == change.Hash {
		return nil
	}
	if change.Expected == nil || current == nil && *change.Expected != 0 || current != nil && current.Version != *change.Expected {
		return ErrVersionMismatch
	}
	var credit int64
	if pin != nil {
		credit = pin.Size
	}
	if err := s.preflightUpload(change, uploadStorageDelta(current, change.Size)-credit); err != nil {
		return err
	}
	return s.stageSyncBlob(change, content)
}
