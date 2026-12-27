package services

import (
	"time"

	"github.com/rs/zerolog/log"
	"go.mongodb.org/mongo-driver/bson/primitive"
)

type liveSockets interface {
	ConnectedUserIDs() []string
	Disconnect(userID string)
}

type activeUsers interface {
	ActiveUserIDs(ids []primitive.ObjectID) (map[primitive.ObjectID]bool, error)
}

func RevalidateSockets(sockets liveSockets, users activeUsers) {
	connected := sockets.ConnectedUserIDs()
	ids := make([]primitive.ObjectID, 0, len(connected))
	for _, hex := range connected {
		if id, err := primitive.ObjectIDFromHex(hex); err == nil {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return
	}
	active, err := users.ActiveUserIDs(ids)
	if err != nil {
		log.Error().Err(err).Msg("socket revalidation")
		return
	}
	for _, id := range ids {
		if !active[id] {
			sockets.Disconnect(id.Hex())
		}
	}
}

func RevalidateSocketsEvery(sockets liveSockets, users activeUsers, interval time.Duration) {
	for {
		RevalidateSockets(sockets, users)
		time.Sleep(interval)
	}
}
