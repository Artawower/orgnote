package repositories

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestWriteContext_EndsAtTheDeadlinePlusTimeoutWhenThatComesFirst(t *testing.T) {
	ctx, cancel := writeContext(time.Now().Add(-time.Hour), 20*time.Second)
	defer cancel()
	if !errors.Is(ctx.Err(), context.DeadlineExceeded) {
		t.Fatal("a mutation resumed long after its deadline must not get a live write context")
	}
	ctx, cancel = writeContext(time.Time{}, 20*time.Second)
	defer cancel()
	if ctx.Err() == nil {
		t.Fatal("a mutation without a deadline must fail closed")
	}
}

func TestWriteContext_KeepsTheRelativeTimeoutForALiveMutation(t *testing.T) {
	ctx, cancel := writeContext(time.Now().Add(time.Hour), 20*time.Second)
	defer cancel()
	end, ok := ctx.Deadline()
	if !ok || time.Until(end) > 20*time.Second || ctx.Err() != nil {
		t.Fatal("a live mutation keeps the operation timeout")
	}
}
