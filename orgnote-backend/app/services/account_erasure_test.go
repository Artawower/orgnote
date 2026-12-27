package services

import (
	"errors"
	"orgnote/app/models"
	"orgnote/app/repositories"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/bson/primitive"
)

type fakeErasureUsers struct {
	deleting map[primitive.ObjectID]time.Time
	live     map[primitive.ObjectID]string
	erased   []primitive.ObjectID
}

func (f *fakeErasureUsers) MarkDeleting(id primitive.ObjectID, token string, _ time.Time) (bool, error) {
	if f.live[id] != token {
		return false, nil
	}
	f.deleting[id] = time.Now()
	return true, nil
}

func (f *fakeErasureUsers) DeletingUsers() ([]repositories.DeletingUser, error) {
	users := make([]repositories.DeletingUser, 0, len(f.deleting))
	for id, at := range f.deleting {
		users = append(users, repositories.DeletingUser{ID: id, DeletingAt: at})
	}
	return users, nil
}

func (f *fakeErasureUsers) EraseDeletingUser(id primitive.ObjectID) error {
	delete(f.deleting, id)
	f.erased = append(f.erased, id)
	return nil
}

type fakeErasureFiles struct {
	purges   int
	err      error
	leftover bool
}

func (f *fakeErasureFiles) PurgeOwner(primitive.ObjectID) error {
	f.purges++
	return f.err
}

func (f *fakeErasureFiles) OwnerHasData(primitive.ObjectID) (bool, error) { return f.leftover, nil }

type fakeSockets struct{ closed []string }

func (f *fakeSockets) Disconnect(userID string) { f.closed = append(f.closed, userID) }

const testUploadTimeout = time.Minute

func newErasureFixture() (*AccountErasureService, *fakeErasureUsers, *fakeErasureFiles, *fakeSockets) {
	users := &fakeErasureUsers{deleting: map[primitive.ObjectID]time.Time{}, live: map[primitive.ObjectID]string{}}
	files := &fakeErasureFiles{}
	sockets := &fakeSockets{}
	service := NewAccountErasureService(users, files, newMockBlobStorage(), sockets)
	service.Enable()
	return service, users, files, sockets
}

func signedInUser(users *fakeErasureUsers, at time.Time) *models.User {
	user := &models.User{ID: primitive.NewObjectID(), Token: "live", AuthenticatedAt: &at}
	users.live[user.ID] = user.Token
	return user
}

func TestAccountErasureRequest_RejectsApiTokensStaleOrFutureSignIns(t *testing.T) {
	service, users, _, sockets := newErasureFixture()
	now := time.Now()
	cases := []struct {
		user  *models.User
		token string
	}{
		{signedInUser(users, now), "api-token"},
		{signedInUser(users, now), ""},
		{signedInUser(users, now.Add(-RecentSignInWindow-time.Second)), "live"},
		{signedInUser(users, now.Add(time.Minute)), "live"},
		{&models.User{ID: primitive.NewObjectID(), Token: "live"}, "live"},
	}
	for _, c := range cases {
		if err := service.Request(c.user, c.token, now); !errors.Is(err, ErrReauthRequired) {
			t.Fatalf("expected reauth for %+v, got %v", c, err)
		}
	}
	if len(users.deleting) != 0 || len(sockets.closed) != 0 {
		t.Fatal("a rejected request must not fence or disconnect")
	}
}

func TestAccountErasureRequest_FailsClosedUntilIdentitiesAreVerifiedUnique(t *testing.T) {
	users := &fakeErasureUsers{deleting: map[primitive.ObjectID]time.Time{}, live: map[primitive.ObjectID]string{}}
	sockets := &fakeSockets{}
	service := NewAccountErasureService(users, &fakeErasureFiles{}, newMockBlobStorage(), sockets)
	user := signedInUser(users, time.Now())
	if err := service.Request(user, "live", time.Now()); !errors.Is(err, ErrErasureUnavailable) {
		t.Fatalf("expected erasure unavailable, got %v", err)
	}
	if len(users.deleting) != 0 || len(sockets.closed) != 0 {
		t.Fatal("a disabled service must not fence or disconnect")
	}
}

func TestAccountErasureRequest_RejectsATokenReplacedBySignInElsewhere(t *testing.T) {
	service, users, _, _ := newErasureFixture()
	user := signedInUser(users, time.Now())
	users.live[user.ID] = "newer-sign-in"
	if err := service.Request(user, "live", time.Now()); !errors.Is(err, ErrReauthRequired) {
		t.Fatalf("a superseded token must not fence the account, got %v", err)
	}
}

func TestAccountErasureRequest_FencesAndDisconnectsBeforeReturning(t *testing.T) {
	service, users, _, sockets := newErasureFixture()
	user := signedInUser(users, time.Now())
	if err := service.Request(user, "live", time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, ok := users.deleting[user.ID]; !ok || len(sockets.closed) != 1 || sockets.closed[0] != user.ID.Hex() {
		t.Fatal("expected the account fenced and its sockets closed synchronously")
	}
}

func TestAccountErasureSettle_KeepsTheJobUntilPreFenceWritersHaveFinished(t *testing.T) {
	service, users, files, _ := newErasureFixture()
	id := primitive.NewObjectID()
	fencedAt := time.Now()
	users.deleting[id] = fencedAt
	user := repositories.DeletingUser{ID: id, DeletingAt: fencedAt}

	if err := service.Settle(user, fencedAt.Add(testUploadTimeout)); !errors.Is(err, errErasurePending) {
		t.Fatalf("expected pending inside the drain window, got %v", err)
	}
	if files.purges != 1 || len(users.erased) != 0 {
		t.Fatal("inside the window it must sweep but keep the account fenced")
	}
	if err := service.Settle(user, fencedAt.Add(service.drain)); err != nil {
		t.Fatal(err)
	}
	if len(users.erased) != 1 {
		t.Fatal("after the window the account must be erased")
	}
}

func TestAccountErasureSettle_RemovesOnlyTheUsersBlobs(t *testing.T) {
	service, users, _, _ := newErasureFixture()
	blobs := service.blobs.(*mockBlobStorage)
	id, other := primitive.NewObjectID(), primitive.NewObjectID()
	blobs.blobs[id.Hex()+"/a"] = []byte("a")
	blobs.blobs[other.Hex()+"/b"] = []byte("b")
	fencedAt := time.Now().Add(-time.Hour)
	users.deleting[id] = fencedAt
	if err := service.Settle(repositories.DeletingUser{ID: id, DeletingAt: fencedAt}, time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, ok := blobs.blobs[id.Hex()+"/a"]; ok {
		t.Fatal("the user's blobs must be removed")
	}
	if _, ok := blobs.blobs[other.Hex()+"/b"]; !ok {
		t.Fatal("other users' blobs must survive")
	}
}

func TestAccountErasureSettle_KeepsTheAccountWhenDataReappearsOrAPurgeFails(t *testing.T) {
	service, users, files, sockets := newErasureFixture()
	id := primitive.NewObjectID()
	fencedAt := time.Now().Add(-time.Hour)
	users.deleting[id] = fencedAt
	user := repositories.DeletingUser{ID: id, DeletingAt: fencedAt}

	files.leftover = true
	if err := service.Settle(user, time.Now()); !errors.Is(err, errErasureLeftover) {
		t.Fatalf("expected leftover data to keep the job, got %v", err)
	}
	files.leftover, files.err = false, errors.New("mongo unavailable")
	if err := service.Settle(user, time.Now()); err == nil {
		t.Fatal("expected the purge error")
	}
	if len(users.erased) != 0 {
		t.Fatal("a failed erasure must leave the account fenced for resume")
	}
	files.err = nil
	service.Resume(time.Now())
	if len(users.erased) != 1 || len(sockets.closed) != 1 {
		t.Fatal("resume must disconnect and finish the fenced account")
	}
}
