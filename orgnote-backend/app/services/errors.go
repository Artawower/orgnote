package services

import (
	"errors"
	"orgnote/app/repositories"
)

var (
	ErrSyncReset            = errors.New("sync reset failed")
	ErrSyncBlobStaging      = errors.New("could not stage sync blob")
	ErrInvalidSyncCursor    = repositories.ErrInvalidSyncCursor
	ErrNoStorageQuota       = errors.New("no storage quota: subscription required")
	ErrStorageQuotaExceeded = repositories.ErrSyncQuota
	ErrStaleSyncGeneration  = repositories.ErrStaleSyncGeneration
	ErrFileNotFound         = errors.New("file not found")
	ErrFileDeleted          = errors.New("file deleted")
	ErrBlobNotFound         = errors.New("blob not found")
	ErrHashMismatch         = errors.New("hash mismatch")
	ErrFileTooLarge         = errors.New("file too large")
	ErrVersionMismatch      = repositories.ErrVersionMismatch
)

type VersionMismatchError = repositories.VersionMismatchError
