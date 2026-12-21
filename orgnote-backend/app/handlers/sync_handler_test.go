package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"orgnote/app/infrastructure"
	"orgnote/app/models"
	"orgnote/app/repositories"
	"orgnote/app/services"
	"testing"
	"time"

	"github.com/gofiber/fiber/v2"
	"go.mongodb.org/mongo-driver/bson/primitive"
)

type TestStruct struct {
	Path string `validate:"filepath"`
}

func TestValidateFilePath_Valid(t *testing.T) {
	v := NewValidator()

	tests := []string{
		"notes/my-note.org",
		"folder/subfolder/note.org",
		"readme.md",
		"notes/my.note.org",
		"заметки/файл.org",
		"programming/rust/Rust. Borrowing..org",
		"programming/rust/Rust. Type alias..org",
		"notes/file..org",
		"notes/some..thing.org",
		"notes/file...txt",
		"notes/Mr.. Smith.org",
	}

	for _, path := range tests {
		s := TestStruct{Path: path}
		errs := v.Validate(s)
		if len(errs) > 0 {
			t.Errorf("validateFilePath(%q) unexpected error: %v", path, errs)
		}
	}
}

func TestValidateFilePath_Invalid(t *testing.T) {
	v := NewValidator()

	tests := []struct {
		path string
		desc string
	}{
		{"", "empty path"},
		{"notes/../secret/file.org", "path traversal with parent reference"},
		{"../secret/file.org", "path traversal at start"},
		{"notes/folder/..", "path traversal as last segment"},
		{"..", "bare path traversal"},
		{"notes/CON.txt", "windows reserved CON"},
		{"PRN/file.org", "windows reserved PRN"},
		{"folder/NUL", "windows reserved NUL"},
		{"COM1.org", "windows reserved COM1"},
		{"notes/LPT1.txt", "windows reserved LPT1"},
		{"notes//file.org", "empty segment"},
	}

	for _, tt := range tests {
		s := TestStruct{Path: tt.path}
		errs := v.Validate(s)
		if len(errs) == 0 {
			t.Errorf("validateFilePath(%q) expected error for %s", tt.path, tt.desc)
		}
	}
}

type syncTestStore struct {
	services.FileMetadataStore
	infrastructure.BlobStorage
	file *models.FileMetadata
}

func (s syncTestStore) GetByPath(primitive.ObjectID, string) (*models.FileMetadata, error) {
	return s.file, nil
}

func (s syncTestStore) Download(string, string) ([]byte, error) {
	return []byte("abc"), nil
}

func (s syncTestStore) SoftDeleteByPath(_ primitive.ObjectID, path string, version *int) (*models.FileMetadata, error) {
	return nil, &repositories.VersionMismatchError{Path: path, ServerVersion: *version + 1, Deleted: true}
}

func syncRequest(t *testing.T, method, query string, file *models.FileMetadata) *http.Response {
	t.Helper()
	store := syncTestStore{file: file}
	service := services.NewSyncService(store, nil, nil, store, services.SyncServiceConfig{})
	app := fiber.New()
	auth := func(c *fiber.Ctx) error {
		c.Locals("user", &models.User{})
		return c.Next()
	}
	RegisterSyncHandler(app, service, auth, auth, auth)
	resp, err := app.Test(httptest.NewRequest(method, "/sync/files?path=test.txt"+query, nil))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	return resp
}

func TestDeleteFile_RejectsMissingOrInvalidVersion(t *testing.T) {
	for _, query := range []string{"", "&version=0", "&version=-1", "&version=invalid"} {
		resp := syncRequest(t, http.MethodDelete, query, nil)
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("query %q: got %d", query, resp.StatusCode)
		}
	}
}

func TestDeleteFile_ReturnsTombstoneConflict(t *testing.T) {
	resp := syncRequest(t, http.MethodDelete, "&version=4", nil)
	var conflict models.VersionConflictResponse
	if err := json.NewDecoder(resp.Body).Decode(&conflict); err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusConflict || conflict.ServerVersion != 5 || !conflict.Deleted {
		t.Fatalf("expected versioned 409, got %d %+v", resp.StatusCode, conflict)
	}
}

func TestDownloadFile_ReturnsSnapshotHeaders(t *testing.T) {
	file := &models.FileMetadata{Path: "/test.txt", Version: 7, ContentHash: "hash", Size: 3}
	resp := syncRequest(t, http.MethodGet, "", file)
	if resp.StatusCode != http.StatusOK || resp.Header.Get("X-Content-Hash") != "hash" || resp.Header.Get("X-File-Version") != "7" {
		t.Fatalf("unexpected response: %d %v", resp.StatusCode, resp.Header)
	}
}

func TestDownloadFile_DistinguishesTombstoneFromMissingFile(t *testing.T) {
	now := time.Now()
	for _, file := range []*models.FileMetadata{nil, {Version: 8, DeletedAt: &now}} {
		resp := syncRequest(t, http.MethodGet, "", file)
		var body HttpError[models.FileChange]
		if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != http.StatusNotFound || body.Data.Deleted != (file != nil) || (file != nil && body.Data.Version != file.Version) {
			t.Fatalf("unexpected response: %d %+v", resp.StatusCode, body)
		}
	}
}
