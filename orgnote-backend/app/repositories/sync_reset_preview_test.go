package repositories

import (
	"testing"
	"time"
)

func TestResetPreviewBindsTokenToGenerationSequenceAndExpiry(t *testing.T) {
	now := time.UnixMilli(1000)
	head := resetHead{Generation: "current", Sequence: 4}
	preview := head.issuePreview(3, now)
	if preview.Count != 3 || head.Preview.Count != 3 || preview.Generation != head.Generation || preview.Token == head.Preview.Digest {
		t.Fatal("invalid reset preview")
	}
	if !head.accepts(preview.Token, preview.ExpiresAt.Add(-time.Millisecond)) {
		t.Fatal("valid preview rejected")
	}
	if head.accepts("", now) || head.accepts("wrong", now) || head.accepts(preview.Token, preview.ExpiresAt) {
		t.Fatal("missing, invalid or expired token accepted")
	}
	changed := head
	changed.Sequence++
	if changed.accepts(preview.Token, now) {
		t.Fatal("accepted a write after preview")
	}
	changed = head
	changed.Generation = "rotated"
	if changed.accepts(preview.Token, now) {
		t.Fatal("accepted a previous generation")
	}
}

func TestResetPreviewRejectsReplacedAndConsumedToken(t *testing.T) {
	now := time.UnixMilli(1000)
	head := resetHead{Generation: "initial"}
	old := head.issuePreview(0, now)
	current := head.issuePreview(0, now)
	if head.accepts(old.Token, now) || !head.accepts(current.Token, now) {
		t.Fatal("only the latest preview should be valid")
	}
	head.Preview = resetClaims{}
	if head.accepts(current.Token, now) {
		t.Fatal("consumed preview accepted")
	}
}
