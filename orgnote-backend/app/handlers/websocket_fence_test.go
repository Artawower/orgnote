package handlers

import "testing"

func TestWebSocketRegister_RejectsUsersFencedBeforeTheirUpgradeRegisters(t *testing.T) {
	h := NewWebSocketHandler()
	if !h.register("open", &ThreadSafeConn{ID: "a"}) {
		t.Fatal("an unfenced user must register")
	}
	h.Disconnect("fenced")
	if h.register("fenced", &ThreadSafeConn{ID: "b"}) {
		t.Fatal("a socket accepted before the fence must not register after it")
	}
	if len(h.clients["fenced"]) != 0 {
		t.Fatal("a fenced user must hold no sockets")
	}
}
