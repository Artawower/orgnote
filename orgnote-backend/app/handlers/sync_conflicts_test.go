package handlers

import (
	"strings"
	"testing"
)

func TestConflictHeaderRejectsUnsafePaths(t *testing.T) {
	validator := NewValidator()
	header := conflictHeader{ID: strings.Repeat("a", 64), Generation: "first", Status: "open", Reason: "edit-edit", Path: "/notes/test.org"}
	if len(validator.Validate(&header)) != 0 {
		t.Fatal("valid header rejected")
	}
	for _, path := range []string{"/../note.org", "/folder//note.org", "//note.org", "/CON"} {
		header.Path = path
		if len(validator.Validate(&header)) == 0 {
			t.Fatal("invalid path accepted")
		}
	}
}
