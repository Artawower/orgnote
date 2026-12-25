package services

import (
	"errors"
	"orgnote/app/infrastructure"
	"orgnote/app/models"
	"orgnote/app/tools"

	"go.mongodb.org/mongo-driver/bson/primitive"
)

var errRevisionUnavailable = errors.New("could not read sync revision")

func (s *SyncService) ListRevisions(owner primitive.ObjectID, path string, before, limit int) ([]models.FileChange, error) {
	files, err := s.history.Revisions(owner, tools.NormalizeFilePath(path), before, limit)
	if err != nil {
		return nil, errRevisionUnavailable
	}
	for _, file := range files {
		if file.UserID != owner {
			return nil, errRevisionUnavailable
		}
	}
	return s.mapToChanges(files), nil
}

func (s *SyncService) DownloadRevision(owner primitive.ObjectID, path string, version int) ([]byte, *models.FileMetadata, error) {
	file, err := s.history.Revision(owner, tools.NormalizeFilePath(path), version)
	if err != nil {
		return nil, nil, errRevisionUnavailable
	}
	content, err := s.revisionBytes(owner, version, file)
	if err != nil && !errors.Is(err, ErrFileDeleted) {
		return nil, nil, err
	}
	return content, file, err
}

func (s *SyncService) revisionBytes(owner primitive.ObjectID, version int, file *models.FileMetadata) ([]byte, error) {
	if file == nil || file.UserID != owner || file.Version != version {
		return nil, ErrFileNotFound
	}
	if file.DeletedAt != nil {
		return nil, ErrFileDeleted
	}
	return s.verifiedBlob(owner, file.ContentHash, file.Size)
}

func (s *SyncService) verifiedBlob(owner primitive.ObjectID, hash string, size int64) ([]byte, error) {
	if size > s.maxFileSize {
		return nil, ErrFileTooLarge
	}
	content, err := s.blobStorage.Download(owner.Hex(), hash)
	if err != nil {
		return nil, errRevisionUnavailable
	}
	if content == nil {
		return nil, ErrBlobNotFound
	}
	if int64(len(content)) != size || infrastructure.ComputeHash(content) != hash {
		return nil, errRevisionUnavailable
	}
	return content, nil
}
