package repositories

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"math"
	"time"
)

const resetPreviewTTL = 5 * time.Minute

type SyncResetPreview struct {
	Token      string    `json:"token"`
	Generation string    `json:"generation"`
	Count      int64     `json:"count"`
	ExpiresAt  time.Time `json:"expiresAt"`
}

type resetHead struct {
	Generation string      `bson:"generation"`
	Sequence   int64       `bson:"sequence"`
	Preview    resetClaims `bson:"preview"`
}

type resetClaims struct {
	Digest     string    `bson:"digest"`
	Generation string    `bson:"generation"`
	Sequence   int64     `bson:"sequence"`
	Count      int64     `bson:"count"`
	ExpiresAt  time.Time `bson:"expiresAt"`
}

func resetDigest(token string) string {
	digest := sha256.Sum256([]byte(token))
	return hex.EncodeToString(digest[:])
}

func (head *resetHead) issuePreview(count int64, now time.Time) *SyncResetPreview {
	token := rand.Text()
	expires := now.UTC().Truncate(time.Millisecond).Add(resetPreviewTTL)
	head.Preview = resetClaims{
		Digest: resetDigest(token), Generation: head.Generation, Sequence: head.Sequence,
		Count: count, ExpiresAt: expires,
	}
	return &SyncResetPreview{Token: token, Generation: head.Generation, Count: count, ExpiresAt: expires}
}

func (head resetHead) accepts(token string, now time.Time) bool {
	p := head.Preview
	return token != "" && p.Digest == resetDigest(token) && now.Before(p.ExpiresAt) &&
		head.Generation != "" && p.Generation == head.Generation && p.Count >= 0 &&
		head.Sequence >= 0 && head.Sequence < math.MaxInt64 && p.Sequence == head.Sequence
}
