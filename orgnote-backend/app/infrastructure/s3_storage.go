package infrastructure

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

type S3Storage struct {
	client          *minio.Client
	bucketName      string
	uploadTimeout   time.Duration
	downloadTimeout time.Duration
}

type S3Config struct {
	Endpoint        string
	AccessKeyID     string
	SecretAccessKey string
	BucketName      string
	UseSSL          bool
	UploadTimeout   int
	DownloadTimeout int
}

func NewS3Storage(cfg S3Config) (*S3Storage, error) {
	client, err := minio.New(cfg.Endpoint, &minio.Options{
		Creds:  credentials.NewStaticV4(cfg.AccessKeyID, cfg.SecretAccessKey, ""),
		Secure: cfg.UseSSL,
	})
	if err != nil {
		return nil, fmt.Errorf("s3 storage: init client: %v", err)
	}

	if err = ensureBucketExists(client, cfg.BucketName); err != nil {
		return nil, err
	}

	return &S3Storage{
		client:          client,
		bucketName:      cfg.BucketName,
		uploadTimeout:   min(time.Duration(cfg.UploadTimeout)*time.Second, MaxBlobUploadTimeout),
		downloadTimeout: time.Duration(cfg.DownloadTimeout) * time.Second,
	}, nil
}

func ensureBucketExists(client *minio.Client, bucketName string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	exists, err := client.BucketExists(ctx, bucketName)
	if err != nil {
		return fmt.Errorf("s3 storage: check bucket: %v", err)
	}

	if exists {
		return nil
	}

	if err = client.MakeBucket(ctx, bucketName, minio.MakeBucketOptions{}); err != nil {
		return fmt.Errorf("s3 storage: create bucket: %v", err)
	}

	return nil
}

func (s *S3Storage) getObjectKey(userID string, contentHash string) string {
	return userID + "/" + contentHash
}

func (s *S3Storage) contextWithTimeout(timeout time.Duration) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), timeout)
}

func isNoSuchKeyError(err error) bool {
	return minio.ToErrorResponse(err).Code == "NoSuchKey"
}

const MaxBlobUploadTimeout = 5 * time.Minute

func (s *S3Storage) Upload(parent context.Context, userID string, contentHash string, content []byte) error {
	if err := s.verifyHash(contentHash, content); err != nil {
		return err
	}

	ctx, cancel := context.WithTimeout(parent, s.uploadTimeout)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("s3 storage: upload not started: %w", err)
	}

	objectKey := s.getObjectKey(userID, contentHash)
	reader := bytes.NewReader(content)

	_, err := s.client.PutObject(ctx, s.bucketName, objectKey, reader, int64(len(content)), minio.PutObjectOptions{
		ContentType: "application/octet-stream",
	})
	if err != nil {
		return fmt.Errorf("s3 storage: upload: %v", err)
	}

	return nil
}

func (s *S3Storage) verifyHash(expected string, content []byte) error {
	computed := ComputeHash(content)
	if computed != expected {
		return fmt.Errorf("s3 storage: hash mismatch: expected %s, got %s", expected, computed)
	}
	return nil
}

func (s *S3Storage) Download(userID string, contentHash string) ([]byte, error) {
	ctx, cancel := s.contextWithTimeout(s.downloadTimeout)
	defer cancel()

	objectKey := s.getObjectKey(userID, contentHash)

	object, err := s.client.GetObject(ctx, s.bucketName, objectKey, minio.GetObjectOptions{})
	if err != nil {
		return nil, fmt.Errorf("s3 storage: download: %v", err)
	}
	defer object.Close()

	content, err := io.ReadAll(object)
	if err == nil {
		return content, nil
	}

	if isNoSuchKeyError(err) {
		return nil, nil
	}

	return nil, fmt.Errorf("s3 storage: download: %v", err)
}

func (s *S3Storage) Exists(userID string, contentHash string) (bool, error) {
	ctx, cancel := s.contextWithTimeout(10 * time.Second)
	defer cancel()

	objectKey := s.getObjectKey(userID, contentHash)

	_, err := s.client.StatObject(ctx, s.bucketName, objectKey, minio.StatObjectOptions{})
	if err == nil {
		return true, nil
	}

	if isNoSuchKeyError(err) {
		return false, nil
	}

	return false, fmt.Errorf("s3 storage: exists: %v", err)
}

func (s *S3Storage) Delete(userID string, contentHash string) error {
	ctx, cancel := s.contextWithTimeout(10 * time.Second)
	defer cancel()

	objectKey := s.getObjectKey(userID, contentHash)

	if err := s.client.RemoveObject(ctx, s.bucketName, objectKey, minio.RemoveObjectOptions{}); err != nil {
		return fmt.Errorf("s3 storage: delete: %v", err)
	}

	return nil
}

func (s *S3Storage) ListBlobs(userID string) ([]BlobInfo, error) {
	ctx, cancel := s.contextWithTimeout(s.downloadTimeout)
	defer cancel()

	prefix := userID + "/"
	objectCh := s.client.ListObjects(ctx, s.bucketName, minio.ListObjectsOptions{
		Prefix:    prefix,
		Recursive: true,
	})

	return s.collectBlobs(objectCh, prefix)
}

func (s *S3Storage) collectBlobs(objectCh <-chan minio.ObjectInfo, prefix string) ([]BlobInfo, error) {
	var blobs []BlobInfo

	for object := range objectCh {
		if object.Err != nil {
			return nil, fmt.Errorf("s3 storage: list blobs: %v", object.Err)
		}

		blobs = append(blobs, BlobInfo{
			Hash:      object.Key[len(prefix):],
			Size:      object.Size,
			CreatedAt: object.LastModified,
		})
	}

	return blobs, nil
}

const prefixListTimeout = 10 * time.Minute

func (s *S3Storage) DeleteAll(userID string) error {
	ctx, cancel := s.contextWithTimeout(prefixListTimeout)
	defer cancel()
	return s.deleteAll(ctx, userID+"/")
}

func (s *S3Storage) deleteAll(ctx context.Context, prefix string) error {
	if err := s.removeVersions(ctx, prefix); err != nil {
		return fmt.Errorf("s3 storage: delete all: %v", err)
	}
	if err := s.removeIncompleteUploads(ctx, prefix); err != nil {
		return fmt.Errorf("s3 storage: delete all: %v", err)
	}
	return nil
}

func (s *S3Storage) HasAny(userID string) (bool, error) {
	ctx, cancel := s.contextWithTimeout(prefixListTimeout)
	defer cancel()
	found, err := s.hasAny(ctx, userID+"/")
	if err != nil {
		return false, fmt.Errorf("s3 storage: has any: %v", err)
	}
	return found, nil
}

func (s *S3Storage) hasAny(ctx context.Context, prefix string) (bool, error) {
	opts := minio.ListObjectsOptions{Prefix: prefix, Recursive: true, WithVersions: true, MaxKeys: 1}
	if object, ok := <-s.client.ListObjects(ctx, s.bucketName, opts); ok {
		return object.Err == nil, object.Err
	}
	if err := ctx.Err(); err != nil {
		return false, err
	}
	found := false
	err := s.eachIncompleteUpload(ctx, prefix, func(minio.ObjectMultipartInfo) error {
		found = true
		return errStopListing
	})
	if errors.Is(err, errStopListing) {
		return found, nil
	}
	return false, err
}

var errStopListing = errors.New("stop listing")

// MinIO lists incomplete uploads only per exact key or for the whole bucket, so filter by owner here.
func (s *S3Storage) eachIncompleteUpload(ctx context.Context, prefix string, visit func(minio.ObjectMultipartInfo) error) error {
	uploads := s.client.ListIncompleteUploads(ctx, s.bucketName, "", true)
	return eachListed(ctx, uploads, func(upload minio.ObjectMultipartInfo) error {
		if upload.Err != nil {
			return upload.Err
		}
		if !strings.HasPrefix(upload.Key, prefix) {
			return nil
		}
		return visit(upload)
	})
}

// A listing also closes when ctx ends, so it is complete only while ctx is still live.
func eachListed[T any](ctx context.Context, items <-chan T, visit func(T) error) error {
	for item := range items {
		if err := visit(item); err != nil {
			return err
		}
	}
	return ctx.Err()
}

func (s *S3Storage) removeVersions(ctx context.Context, prefix string) error {
	objects := s.client.ListObjects(ctx, s.bucketName, minio.ListObjectsOptions{
		Prefix:       prefix,
		Recursive:    true,
		WithVersions: true,
	})
	return eachListed(ctx, objects, func(object minio.ObjectInfo) error {
		if object.Err != nil {
			return object.Err
		}
		return s.removeVersion(object.Key, object.VersionID)
	})
}

func (s *S3Storage) removeVersion(key, versionID string) error {
	ctx, cancel := s.contextWithTimeout(30 * time.Second)
	defer cancel()
	return s.client.RemoveObject(ctx, s.bucketName, key, minio.RemoveObjectOptions{VersionID: versionID})
}

func (s *S3Storage) removeIncompleteUploads(ctx context.Context, prefix string) error {
	return s.eachIncompleteUpload(ctx, prefix, func(upload minio.ObjectMultipartInfo) error {
		removeCtx, cancel := s.contextWithTimeout(30 * time.Second)
		defer cancel()
		return s.client.RemoveIncompleteUpload(removeCtx, s.bucketName, upload.Key)
	})
}
