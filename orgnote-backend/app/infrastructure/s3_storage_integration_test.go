package infrastructure

import (
	"context"
	"crypto/rand"
	"io"
	"net/http"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

// Runs only against the disposable server started by minio/smoke.sh.
func s3TestStorage(t *testing.T, versioned bool) *S3Storage {
	t.Helper()
	endpoint := os.Getenv("ORGNOTE_TEST_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("run sh minio/smoke.sh to test on a disposable MinIO")
	}
	bucket := "fixture-" + randomHex(t)
	storage, err := NewS3Storage(S3Config{
		Endpoint: endpoint, AccessKeyID: os.Getenv("ORGNOTE_TEST_S3_USER"),
		SecretAccessKey: os.Getenv("ORGNOTE_TEST_S3_PASSWORD"), BucketName: bucket,
		UploadTimeout: 60, DownloadTimeout: 60,
	})
	if err != nil {
		t.Fatal(err)
	}
	if versioned {
		if err := storage.client.EnableVersioning(t.Context(), bucket); err != nil {
			t.Fatal(err)
		}
	}
	return storage
}

func randomHex(t *testing.T) string {
	t.Helper()
	b := make([]byte, 6)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return ComputeHash(b)[:12]
}

func randomContent(t *testing.T, size int) []byte {
	t.Helper()
	content := make([]byte, size)
	if _, err := rand.Read(content); err != nil {
		t.Fatal(err)
	}
	return content
}

func requireEmpty(t *testing.T, storage *S3Storage, owner string) {
	t.Helper()
	if err := storage.DeleteAll(owner); err != nil {
		t.Fatal(err)
	}
	if left, err := storage.HasAny(owner); err != nil || left {
		t.Fatalf("data left under the owner prefix: %v", err)
	}
}

func checkDelayedUpload(t *testing.T, versioned bool) {
	storage := s3TestStorage(t, versioned)
	owner := randomHex(t)
	content := randomContent(t, 1024)
	hash := ComputeHash(content)

	expired, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancel()
	if err := storage.Upload(expired, owner, hash, content); err == nil {
		t.Fatal("an expired upload must not start")
	}
	if exists, err := storage.Exists(owner, hash); err != nil || exists {
		t.Fatalf("an expired upload left an object: %v", err)
	}

	if err := storage.Upload(context.Background(), owner, hash, content); err != nil {
		t.Fatal(err)
	}
	if err := storage.Upload(context.Background(), owner, hash, content); err != nil {
		t.Fatal(err)
	}
	requireEmpty(t, storage, owner)
}

func TestS3ReplicaDelayedUploadPlainBucket(t *testing.T)     { checkDelayedUpload(t, false) }
func TestS3ReplicaDelayedUploadVersionedBucket(t *testing.T) { checkDelayedUpload(t, true) }

type startedTransport struct {
	started chan struct{}
	once    sync.Once
}

type throttledBody struct{ io.ReadCloser }

func (b throttledBody) Read(p []byte) (int, error) {
	time.Sleep(time.Millisecond)
	return b.ReadCloser.Read(p[:min(len(p), 32<<10)])
}

func (s *startedTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.Method == http.MethodPut && req.Body != nil {
		s.once.Do(func() { close(s.started) })
		req = req.Clone(req.Context())
		req.Body = throttledBody{req.Body}
	}
	return http.DefaultTransport.RoundTrip(req)
}

func checkCancelledMidFlight(t *testing.T, versioned bool) {
	storage := s3TestStorage(t, versioned)
	transport := &startedTransport{started: make(chan struct{})}
	client, err := minio.New(os.Getenv("ORGNOTE_TEST_S3_ENDPOINT"), &minio.Options{
		Creds:     credentials.NewStaticV4(os.Getenv("ORGNOTE_TEST_S3_USER"), os.Getenv("ORGNOTE_TEST_S3_PASSWORD"), ""),
		Transport: transport,
	})
	if err != nil {
		t.Fatal(err)
	}
	storage.client = client
	owner := randomHex(t)
	large := randomContent(t, 40<<20)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		<-transport.started
		time.Sleep(50 * time.Millisecond)
		cancel()
	}()
	if err := storage.Upload(ctx, owner, ComputeHash(large), large); err == nil {
		t.Fatal("an upload cancelled mid-flight must fail")
	}
	select {
	case <-transport.started:
	default:
		t.Fatal("the PUT never started, so this did not test mid-flight cancellation")
	}
	if exists, err := storage.Exists(owner, ComputeHash(large)); err != nil || exists {
		t.Fatalf("a cancelled upload left an object: %v", err)
	}
	requireEmpty(t, storage, owner)
}

func TestS3ReplicaCancelledMidFlightPlainBucket(t *testing.T)     { checkCancelledMidFlight(t, false) }
func TestS3ReplicaCancelledMidFlightVersionedBucket(t *testing.T) { checkCancelledMidFlight(t, true) }

func TestS3ReplicaPurgeRemovesIncompleteMultipartUploads(t *testing.T) {
	storage := s3TestStorage(t, true)
	owner := randomHex(t)
	core := minio.Core{Client: storage.client}
	if _, err := core.NewMultipartUpload(t.Context(), storage.bucketName, owner+"/pending", minio.PutObjectOptions{}); err != nil {
		t.Fatal(err)
	}
	if left, err := storage.HasAny(owner); err != nil || !left {
		t.Fatalf("an incomplete upload must count as data: %v", err)
	}
	requireEmpty(t, storage, owner)
}
