package services

import (
	"context"
	"orgnote/app/models"
	"orgnote/app/repositories"
	"time"

	"github.com/rs/zerolog/log"
	"go.mongodb.org/mongo-driver/bson/primitive"
)

func (s *SyncService) EnableHistory(history *repositories.FileMetadataRepository) {
	s.history = history
}

func (s *SyncService) ResetEnabled() bool { return s.history != nil && s.resetEnabled }

func (s *SyncService) HistoryEnabled() bool { return s.history != nil }

func (s *SyncService) ChangesV2(owner primitive.ObjectID, checkpoint, cursor string, limit int) (*models.SyncChangesResponse, error) {
	page, err := s.history.ChangesV2(owner, checkpoint, cursor, limit)
	if err != nil {
		return nil, err
	}
	return &models.SyncChangesResponse{
		Conflicts: page.Conflicts, Changes: s.mapToChanges(page.Files), ServerTime: time.Now(),
		Cursor: page.NextCursor, HasMore: page.NextCursor != nil,
		Generation: page.Generation, Checkpoint: page.Checkpoint, ReviewRequired: page.ReviewRequired,
	}, nil
}

func (s *SyncService) publishUpload(change repositories.SyncMutation, content []byte, socket string, delta int64) (*UploadResult, error) {
	if delta > change.Limit {
		return nil, ErrStorageQuotaExceeded
	}
	if err := s.preflightUpload(change, delta); err != nil {
		return nil, err
	}
	if err := s.stageSyncBlob(change, content); err != nil {
		return nil, err
	}
	file, err := s.commitAndNotify(change, socket)
	if err != nil {
		return nil, err
	}
	return &UploadResult{Metadata: file, Uploaded: true}, nil
}

func (s *SyncService) stageSyncBlob(change repositories.SyncMutation, content []byte) error {
	if err := s.beforeWrite(change); err != nil {
		return err
	}
	if err := s.uploadBlob(change, content); err != nil {
		return ErrSyncBlobStaging
	}
	return nil
}

func (s *SyncService) preflightUpload(change repositories.SyncMutation, delta int64) error {
	if err := s.beforeWrite(change); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	head, err := s.history.SyncHead(ctx, change.Owner)
	if err != nil {
		return err
	}
	if change.Generation != head.Generation && (change.Generation != "" || head.Enforce) {
		return ErrStaleSyncGeneration
	}
	if err = s.ensureStorageCounter(change.Owner); err != nil {
		return err
	}
	return s.history.CheckCapacity(ctx, change, delta)
}

func (s *SyncService) commitAndNotify(change repositories.SyncMutation, socket string) (*models.FileMetadata, error) {
	if err := s.beforeWrite(change); err != nil {
		return nil, err
	}
	file, err := s.history.CommitSync(change)
	if err != nil {
		return nil, err
	}
	s.notificationService.NotifySync(change.Owner.Hex(), socket)
	return file, nil
}

func (s *SyncService) previewOrphans(owner primitive.ObjectID) error {
	blobs, err := s.blobStorage.ListBlobs(owner.Hex())
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	retained, err := s.history.RetainedHashes(ctx, owner)
	if err != nil {
		return err
	}
	live, err := s.fileMetadataRepo.GetReferencedHashes(owner)
	if err != nil {
		return err
	}
	referenced := make(map[string]bool, len(retained)+len(live))
	for _, hash := range append(retained, live...) {
		referenced[hash] = true
	}
	cutoff := time.Now().Add(-24 * time.Hour)
	candidates := 0
	for _, blob := range blobs {
		if !referenced[blob.Hash] && blob.CreatedAt.Before(cutoff) {
			candidates++
		}
	}
	log.Info().Int("orphanCandidates", candidates).Msg("sync storage dry run; no blobs or tombstones removed")
	return nil
}

func (s *SyncService) legacyChanges(owner primitive.ObjectID, since time.Time, limit int, cursor *string) (*ChangesResult, error) {
	result, err := s.timestampChanges(owner, since, limit, cursor)
	if err != nil {
		return nil, err
	}
	if err := s.rejectLegacyReadAfterReset(owner); err != nil {
		return nil, err
	}
	return result, nil
}

func (s *SyncService) rejectLegacyReadAfterReset(owner primitive.ObjectID) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	head, err := s.history.SyncHead(ctx, owner)
	if err != nil {
		return err
	}
	if head.Enforce {
		return ErrStaleSyncGeneration
	}
	return nil
}
