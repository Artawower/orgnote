package services

import (
	"errors"
	"testing"

	"go.mongodb.org/mongo-driver/bson/primitive"
)

type fakeLiveSockets struct {
	connected []string
	closed    []string
}

func (f *fakeLiveSockets) ConnectedUserIDs() []string { return f.connected }
func (f *fakeLiveSockets) Disconnect(id string)       { f.closed = append(f.closed, id) }

type fakeActiveUsers struct {
	active map[primitive.ObjectID]bool
	err    error
}

func (f fakeActiveUsers) ActiveUserIDs([]primitive.ObjectID) (map[primitive.ObjectID]bool, error) {
	return f.active, f.err
}

func TestRevalidateSockets_ClosesFencedAndMissingAccountsOnly(t *testing.T) {
	live, gone := primitive.NewObjectID(), primitive.NewObjectID()
	sockets := &fakeLiveSockets{connected: []string{live.Hex(), gone.Hex(), "not-an-id"}}
	RevalidateSockets(sockets, fakeActiveUsers{active: map[primitive.ObjectID]bool{live: true}})
	if len(sockets.closed) != 1 || sockets.closed[0] != gone.Hex() {
		t.Fatalf("expected only the missing account disconnected, got %v", sockets.closed)
	}
}

func TestRevalidateSockets_KeepsSocketsWhenTheLookupFails(t *testing.T) {
	sockets := &fakeLiveSockets{connected: []string{primitive.NewObjectID().Hex()}}
	RevalidateSockets(sockets, fakeActiveUsers{err: errors.New("mongo unavailable")})
	if len(sockets.closed) != 0 {
		t.Fatal("a failed lookup must not disconnect everyone")
	}
}
