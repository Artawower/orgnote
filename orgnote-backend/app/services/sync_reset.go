package services

import (
	"errors"
	"orgnote/app/repositories"
)

func (s *SyncService) PreviewReset(request repositories.SyncReset) (*repositories.SyncResetPreview, error) {
	preview, err := s.history.PreviewReset(request)
	if err != nil {
		return nil, resetError(err)
	}
	return preview, nil
}

func (s *SyncService) ConfirmReset(request repositories.SyncReset) (*repositories.SyncResetResult, error) {
	result, err := s.history.ConfirmReset(request)
	if err != nil {
		return nil, resetError(err)
	}
	s.notificationService.NotifySync(request.Owner.Hex(), "")
	return result, nil
}

func resetError(err error) error {
	if errors.Is(err, ErrStaleSyncGeneration) {
		return ErrStaleSyncGeneration
	}
	return errors.New("sync reset failed")
}
