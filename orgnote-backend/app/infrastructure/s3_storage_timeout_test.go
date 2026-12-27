package infrastructure

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

func stalledStorage(t *testing.T, stallObjects bool) *S3Storage {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, uploads := r.URL.Query()["uploads"]
		if uploads || stallObjects {
			<-r.Context().Done()
			return
		}
		if r.URL.Query().Has("location") {
			_, _ = w.Write([]byte(`<LocationConstraint xmlns="http://s3.amazonaws.com/doc/2006-03-01/"></LocationConstraint>`))
			return
		}
		w.Header().Set("Content-Type", "application/xml")
		_, _ = w.Write([]byte(`<ListVersionsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>fixture</Name><IsTruncated>false</IsTruncated></ListVersionsResult>`))
	}))
	t.Cleanup(server.Close)
	client, err := minio.New(strings.TrimPrefix(server.URL, "http://"), &minio.Options{
		Creds: credentials.NewStaticV4("fixture", "fixture-secret", ""), Region: "us-east-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	return &S3Storage{client: client, bucketName: "fixture", uploadTimeout: time.Minute}
}

func withDeadline(t *testing.T) context.Context {
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	t.Cleanup(cancel)
	return ctx
}

func TestHasAny_ReportsATimedOutListingAsAnErrorNeverAsEmpty(t *testing.T) {
	for _, stallObjects := range []bool{false, true} {
		storage := stalledStorage(t, stallObjects)
		for range 20 {
			found, err := storage.hasAny(withDeadline(t), "owner/")
			if err == nil || found {
				t.Fatalf("stallObjects=%v: a timed-out verification must fail, got found=%v err=%v", stallObjects, found, err)
			}
		}
	}
}

func TestDeleteAll_ReportsATimedOutListingAsAnError(t *testing.T) {
	for _, stallObjects := range []bool{false, true} {
		if err := stalledStorage(t, stallObjects).deleteAll(withDeadline(t), "owner/"); err == nil {
			t.Fatalf("stallObjects=%v: a purge that could not list everything must fail", stallObjects)
		}
	}
}

func TestEachListed_TreatsAListingClosedByAnExpiredContextAsIncomplete(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	closed := make(chan int)
	close(closed)
	if err := eachListed(ctx, closed, func(int) error { return nil }); err == nil {
		t.Fatal("a listing that ended with its context must not count as complete")
	}
	if err := eachListed(context.Background(), closed, func(int) error { return nil }); err != nil {
		t.Fatal(err)
	}
}
