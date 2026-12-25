package repositories

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
)

type feedToken struct {
	Generation string `json:"g"`
	High       int64  `json:"h"`
	Since      int64  `json:"s,omitempty"`
	After      int64  `json:"a,omitempty"`
	ID         string `json:"id,omitempty"`
}

// The checksum is not authorization; reads must still filter by owner.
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
