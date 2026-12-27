package services

import (
	"errors"
	"orgnote/app/infrastructure"
	"orgnote/app/repositories"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/bson/primitive"
)

type fakeFence struct {
	fenced bool
	err    error
}

func (f fakeFence) IsFenced(primitive.ObjectID) (bool, error) { return f.fenced, f.err }

func fencedService(fence WriteFence) *SyncService {
	service := &SyncService{}
	service.UseWriteFence(fence)
	return service
}

func liveMutation() repositories.SyncMutation {
	return repositories.SyncMutation{Owner: primitive.NewObjectID(), Deadline: writeDeadline()}
}

func TestBeforeWrite_RejectsMissingOrExpiredDeadlines(t *testing.T) {
	service := fencedService(fakeFence{})
	for _, deadline := range []time.Time{{}, time.Now().Add(-time.Second)} {
		change := liveMutation()
		change.Deadline = deadline
		if err := service.beforeWrite(change); !errors.Is(err, ErrWriteDeadlineExceeded) {
			t.Fatalf("expected deadline exceeded for %v, got %v", deadline, err)
		}
	}
}

func TestBeforeWrite_StopsWritesForFencedOrMissingAccounts(t *testing.T) {
	if err := fencedService(fakeFence{fenced: true}).beforeWrite(liveMutation()); !errors.Is(err, ErrAccountErased) {
		t.Fatalf("expected account erased, got %v", err)
	}
}

func TestBeforeWrite_FailsClosedWhenTheFenceCannotBeRead(t *testing.T) {
	err := fencedService(fakeFence{err: errors.New("mongo unavailable")}).beforeWrite(liveMutation())
	if err == nil || errors.Is(err, ErrAccountErased) {
		t.Fatalf("expected the repository error, got %v", err)
	}
}

func TestBeforeWrite_AdmitsALiveAccountInsideItsDeadline(t *testing.T) {
	if err := fencedService(fakeFence{}).beforeWrite(liveMutation()); err != nil {
		t.Fatal(err)
	}
}

func TestUploadBlob_RefusesToStartAfterTheAbsoluteWriteEnd(t *testing.T) {
	blobs := newMockBlobStorage()
	service := &SyncService{blobStorage: blobs}
	stalled := liveMutation()
	stalled.Deadline = time.Now().Add(-infrastructure.MaxBlobUploadTimeout - time.Second)
	stalled.Hash = "h"
	if err := service.uploadBlob(stalled, []byte("x")); err == nil {
		t.Fatal("a stalled upload must not start after the drain bound")
	}
	if len(blobs.blobs) != 0 {
		t.Fatal("no blob may land")
	}
	if err := service.uploadBlob(liveMutation(), []byte("x")); err != nil {
		t.Fatal(err)
	}
}

func TestEraseDrain_CoversTheLatestPossibleWriteEnd(t *testing.T) {
	if WriterBudget+infrastructure.MaxBlobUploadTimeout > EraseDrain {
		t.Fatal("a write admitted at its deadline could finish after the drain")
	}
}
