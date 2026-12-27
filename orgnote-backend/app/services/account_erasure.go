package services

import (
	"errors"
	"fmt"
	"orgnote/app/infrastructure"
	"orgnote/app/models"
	"orgnote/app/repositories"
	"sync"
	"time"

	"github.com/rs/zerolog/log"
	"go.mongodb.org/mongo-driver/bson/primitive"
)

var (
	ErrReauthRequired     = errors.New("recent sign-in required")
	ErrErasureUnavailable = errors.New("account erasure unavailable until provider identities are unique")
	errErasurePending     = errors.New("writers admitted before the fence may still be running")
	errErasureLeftover    = errors.New("data reappeared after the final sweep")
)

const RecentSignInWindow = 15 * time.Minute

type erasureUsers interface {
	MarkDeleting(userID primitive.ObjectID, token string, signedInAfter time.Time) (bool, error)
	DeletingUsers() ([]repositories.DeletingUser, error)
	EraseDeletingUser(userID primitive.ObjectID) error
}

type erasureFiles interface {
	PurgeOwner(owner primitive.ObjectID) error
	OwnerHasData(owner primitive.ObjectID) (bool, error)
}

type SocketCloser interface {
	Disconnect(userID string)
}

type AccountErasureService struct {
	users              erasureUsers
	files              erasureFiles
	blobs              infrastructure.BlobStorage
	sockets            SocketCloser
	drain              time.Duration
	running            sync.Map
	identityIndexReady bool
}

func (s *AccountErasureService) Enable() { s.identityIndexReady = true }

func NewAccountErasureService(
	users erasureUsers,
	files erasureFiles,
	blobs infrastructure.BlobStorage,
	sockets SocketCloser,
) *AccountErasureService {
	return &AccountErasureService{users: users, files: files, blobs: blobs, sockets: sockets, drain: EraseDrain}
}

func (s *AccountErasureService) Request(user *models.User, token string, now time.Time) error {
	if !s.identityIndexReady {
		return ErrErasureUnavailable
	}
	if token == "" || token != user.Token || !recentlySignedIn(user, now) {
		return ErrReauthRequired
	}
	fenced, err := s.users.MarkDeleting(user.ID, token, now.Add(-RecentSignInWindow))
	if err != nil {
		return fmt.Errorf("account erasure: request: %v", err)
	}
	if !fenced {
		return ErrReauthRequired
	}
	s.sockets.Disconnect(user.ID.Hex())
	go s.settleLogged(repositories.DeletingUser{ID: user.ID, DeletingAt: now}, now)
	return nil
}

func recentlySignedIn(user *models.User, now time.Time) bool {
	at := user.AuthenticatedAt
	return at != nil && !at.After(now) && now.Sub(*at) <= RecentSignInWindow
}

func (s *AccountErasureService) Settle(user repositories.DeletingUser, now time.Time) error {
	if _, busy := s.running.LoadOrStore(user.ID, true); busy {
		return nil
	}
	defer s.running.Delete(user.ID)
	if err := s.sweep(user.ID); err != nil {
		return err
	}
	if now.Before(user.DeletingAt.Add(s.drain)) {
		return errErasurePending
	}
	if err := s.verifyEmpty(user.ID); err != nil {
		return err
	}
	return s.users.EraseDeletingUser(user.ID)
}

func (s *AccountErasureService) sweep(userID primitive.ObjectID) error {
	if err := s.files.PurgeOwner(userID); err != nil {
		return fmt.Errorf("account erasure: %v", err)
	}
	if err := s.blobs.DeleteAll(userID.Hex()); err != nil {
		return fmt.Errorf("account erasure: %v", err)
	}
	return nil
}

func (s *AccountErasureService) verifyEmpty(userID primitive.ObjectID) error {
	files, err := s.files.OwnerHasData(userID)
	if err != nil {
		return fmt.Errorf("account erasure: %v", err)
	}
	blobs, err := s.blobs.HasAny(userID.Hex())
	if err != nil {
		return fmt.Errorf("account erasure: %v", err)
	}
	if files || blobs {
		return errErasureLeftover
	}
	return nil
}

func (s *AccountErasureService) settleLogged(user repositories.DeletingUser, now time.Time) {
	err := s.Settle(user, now)
	if err == nil || errors.Is(err, errErasurePending) {
		return
	}
	log.Error().Err(err).Str("userId", user.ID.Hex()).Msg("account erasure failed; it will resume")
}

func (s *AccountErasureService) Resume(now time.Time) {
	users, err := s.users.DeletingUsers()
	if err != nil {
		log.Error().Err(err).Msg("account erasure: resume")
		return
	}
	for _, user := range users {
		s.sockets.Disconnect(user.ID.Hex())
	}
	for _, user := range users {
		s.settleLogged(user, now)
	}
}

func (s *AccountErasureService) ResumeEvery(interval time.Duration) {
	for {
		s.Resume(time.Now())
		time.Sleep(interval)
	}
}
