package handlers

import (
	"errors"
	"net/http"
	"orgnote/app/models"
	"orgnote/app/services"
	"strconv"

	"github.com/gofiber/fiber/v2"
)

func (h *SyncHandler) registerHistory(router fiber.Router) {
	router.Get("/history", historyEndpoint(h.listRevisions))
	router.Get("/history/download", historyEndpoint(h.downloadRevision))
	router.Post("/history/restore", historyEndpoint(h.restoreRevision))
}

func historyEndpoint(action func(*fiber.Ctx, *models.User) error) fiber.Handler {
	return func(c *fiber.Ctx) error {
		c.Set("Cache-Control", "no-store")
		user, ok := getUserFromContext(c)
		if !ok || user.ID.IsZero() {
			return c.Status(http.StatusUnauthorized).JSON(NewHttpError[any](ErrAuthRequired, nil))
		}
		return action(c, user)
	}
}

type historyQuery struct {
	FilePathQuery
	Before int `query:"before" validate:"min=0"`
	Limit  int `query:"limit" validate:"min=1,max=500"`
}

// List newest first, including tombstones. Pass the last version as before for the next page.
func (h *SyncHandler) listRevisions(c *fiber.Ctx, user *models.User) error {
	query := historyQuery{Limit: 100}
	if err := c.QueryParser(&query); err != nil || len(h.validate.Validate(&query)) != 0 {
		return h.badRequest(c, "invalid history path or pagination")
	}
	files, err := h.syncService.ListRevisions(user.ID, query.Path, query.Before, query.Limit)
	if err != nil {
		return h.handleError(c, err, "sync handler: list revisions")
	}
	return c.JSON(NewHttpResponse[[]models.FileChange, any](files, nil))
}

func (h *SyncHandler) downloadRevision(c *fiber.Ctx, user *models.User) error {
	query, err := h.parseDeleteFileRequest(c)
	if err != nil {
		return h.badRequest(c, "path and a positive revision version are required")
	}
	content, file, err := h.syncService.DownloadRevision(user.ID, query.Path, query.Version)
	if err != nil {
		return h.revisionError(c, file, err)
	}
	c.Set("Content-Type", "application/octet-stream")
	c.Set("X-Content-Hash", file.ContentHash)
	c.Set("X-File-Version", strconv.Itoa(file.Version))
	c.Set("X-File-Path", file.Path)
	return c.Send(content)
}

func (h *SyncHandler) revisionError(c *fiber.Ctx, file *models.FileMetadata, err error) error {
	if errors.Is(err, services.ErrFileNotFound) {
		return h.notFound(c, "revision not found")
	}
	if errors.Is(err, services.ErrFileDeleted) {
		return c.Status(http.StatusNotFound).JSON(NewHttpError("file deleted", fiber.Map{
			"deleted": true, "version": file.Version,
		}))
	}
	return h.handleError(c, err, "sync handler: read revision")
}

// version selects the retained bytes; expectedVersion guards the current head, even a tombstone.
func (h *SyncHandler) restoreRevision(c *fiber.Ctx, user *models.User) error {
	query, err := h.parseDeleteFileRequest(c)
	if err != nil {
		return h.badRequest(c, "path and a positive revision version are required")
	}
	expected, err := strconv.Atoi(c.Query("expectedVersion"))
	if err != nil || expected <= 0 {
		return h.badRequest(c, "expectedVersion must be a positive integer")
	}
	generation := c.Get("X-Sync-Generation")
	if generation == "" {
		return h.handleError(c, services.ErrStaleSyncGeneration, "sync handler: restore revision")
	}
	content, file, err := h.syncService.DownloadRevision(user.ID, query.Path, query.Version)
	if err != nil {
		return h.revisionError(c, file, err)
	}
	limit, _ := c.Locals(SpaceLimitKey).(int64)
	result, err := h.syncService.UploadWithGeneration(
		generation, user.ID, query.Path, content, file.ContentHash, limit, &expected, c.Get(SocketIDHeader),
	)
	if err != nil {
		return h.handleError(c, err, "sync handler: restore revision")
	}
	return sendRevisionUpload(c, result)
}

func sendRevisionUpload(c *fiber.Ctx, result *services.UploadResult) error {
	file := result.Metadata
	response := &models.FileUploadResponse{
		ID:          file.ID.Hex(),
		Path:        file.Path,
		ContentHash: file.ContentHash,
		Size:        file.Size,
		UpdatedAt:   file.UpdatedAt,
		Version:     file.Version,
		Uploaded:    result.Uploaded,
	}
	return c.JSON(NewHttpResponse[*models.FileUploadResponse, any](response, nil))
}
