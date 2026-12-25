package handlers

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"unicode/utf8"
)

const maxConflictHeader = 8192

type conflictHeader struct {
	ID         string          `json:"id" validate:"required,sha256"`
	Path       string          `json:"path" validate:"required,filepath,max=1024"`
	Generation string          `json:"generation" validate:"required"`
	Status     string          `json:"status" validate:"eq=open"`
	Reason     string          `json:"reason" validate:"oneof=edit-edit edit-delete delete-edit unknown-lineage"`
	LocalSize  *int            `json:"localSize"`
	Local      json.RawMessage `json:"local"`
	Remote     json.RawMessage `json:"remote"`
}

func parseConflictPacket(body []byte) (conflictHeader, bool) {
	var data conflictHeader
	line, content, found := bytes.Cut(body, []byte{'\n'})
	if !found || len(line) > maxConflictHeader || !utf8.Valid(line) || json.Unmarshal(line, &data) != nil {
		return data, false
	}
	if !strings.HasPrefix(data.Path, "/") || strings.ContainsAny(data.Path, "\\:\x00") || strings.Contains(data.Path+"/", "/./") {
		return data, false
	}
	if data.LocalSize == nil || *data.LocalSize < 0 || *data.LocalSize > len(content) {
		return data, false
	}
	if !bytes.HasPrefix(data.Local, []byte("{")) && !bytes.HasPrefix(data.Remote, []byte("{")) {
		return data, false
	}
	split := *data.LocalSize
	return data, validConflictSide(data.Local, content[:split]) && validConflictSide(data.Remote, content[split:])
}

func validConflictSide(raw json.RawMessage, content []byte) bool {
	if string(raw) == `"deleted"` || string(raw) == `"unknown"` {
		return len(content) == 0
	}
	var side struct {
		Hash string `json:"hash"`
	}
	if json.Unmarshal(raw, &side) != nil {
		return false
	}
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:]) == side.Hash
}
