package repositories

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
)

// Checkpoints contain only the generation and high water. A continuation also
// binds the original lower bound and the last emitted (sequence, id) pair.
type feedToken struct {
	Generation string `json:"g"`
	High       int64  `json:"h"`
	Since      int64  `json:"s,omitempty"`
	After      int64  `json:"a,omitempty"`
	ID         string `json:"id,omitempty"`
}

// The checksum detects damage and owner mix-ups. Authorization always comes
// from the authenticated owner in the database filter, never from a token.
func (t feedToken) encode(owner string) (string, error) {
	data, err := json.Marshal(t)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(append([]byte("sync-v2:"+owner+":"), data...))
	return base64.RawURLEncoding.EncodeToString(append(sum[:], data...)), nil
}

func decodeFeedToken(owner, raw string) (feedToken, bool) {
	var token feedToken
	data, err := base64.RawURLEncoding.Strict().DecodeString(raw)
	if err != nil || len(data) <= sha256.Size {
		return token, false
	}
	if json.Unmarshal(data[sha256.Size:], &token) != nil || token.Generation == "" || token.High < 0 {
		return token, false
	}
	canonical, err := token.encode(owner)
	return token, err == nil && canonical == raw
}

func (t feedToken) isCheckpoint() bool {
	return t.ID == "" && t.After == 0 && t.Since == 0
}

func (t feedToken) continues(since int64) bool {
	return t.ID != "" && t.Since == since && t.After > since && t.After <= t.High
}
