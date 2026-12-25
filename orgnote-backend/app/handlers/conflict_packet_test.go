package handlers

import (
	"strings"
	"testing"
)

func TestParseConflictPacket(t *testing.T) {
	const packet = `{"path":"/note.org","localSize":3,"local":{"hash":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"},"remote":"deleted"}` + "\nabc"
	if _, ok := parseConflictPacket([]byte(packet)); !ok {
		t.Fatal("valid edit/delete packet rejected")
	}
	invalid := []string{
		packet + "x", packet[:len(packet)-1], "no header",
		strings.Replace(packet, ":3,", ":-1,", 1),
		strings.Replace(packet, ":3,", ":4,", 1),
		strings.Replace(packet, "abc", "abd", 1),
	}
	for _, bad := range invalid {
		if _, ok := parseConflictPacket([]byte(bad)); ok {
			t.Fatal("accepted invalid packet")
		}
	}
}
