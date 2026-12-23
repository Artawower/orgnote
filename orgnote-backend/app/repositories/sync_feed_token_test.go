package repositories

import (
	"strings"
	"testing"
)

func TestFeedTokenRoundTrip(t *testing.T) {
	for _, token := range []feedToken{
		{Generation: "first"},
		{Generation: "first", Since: -1, ID: "legacy"},
		{Generation: "second", High: 1<<62 + 1, Since: 2, After: 4, ID: "file"},
	} {
		raw, err := token.encode("owner")
		if err != nil {
			t.Fatal(err)
		}
		got, ok := decodeFeedToken("owner", raw)
		if !ok || got != token {
			t.Fatal("feed position changed")
		}
		if _, ok := decodeFeedToken("other", raw); ok {
			t.Fatal("accepted another owner's token")
		}
		for _, bad := range []string{"!", raw[:len(raw)-1], strings.Repeat("A", 5) + raw[5:]} {
			if _, ok := decodeFeedToken("owner", bad); ok {
				t.Fatal("accepted invalid token")
			}
		}
	}
}

func TestFeedTokenRequiresMatchingBoundsAndPurpose(t *testing.T) {
	checkpoint := feedToken{Generation: "first", High: 4}
	if !checkpoint.isCheckpoint() || checkpoint.continues(-1) {
		t.Fatal("checkpoint used as continuation")
	}
	cursor := feedToken{Generation: "first", High: 4, Since: -1, ID: "legacy"}
	if cursor.isCheckpoint() || !cursor.continues(-1) || cursor.continues(0) {
		t.Fatal("wrong bootstrap cursor scope")
	}
	cursor.Since = 1
	for _, after := range []int64{0, 1, 5} {
		cursor.After = after
		if cursor.continues(1) {
			t.Fatal("accepted out-of-window continuation")
		}
	}
}
