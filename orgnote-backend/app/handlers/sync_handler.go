package handlers

import (
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"orgnote/app/models"
	"orgnote/app/services"
	"strconv"
	"time"

	"github.com/gofiber/fiber/v2"
	"github.com/rs/zerolog/log"
)

const syncGenerationHeader = "X-Sync-Generation"

type SyncHandler struct {
	syncService *services.SyncService
	validate    *Validator
}

type GetChangesRequest struct {
	Since  int64  `query:"since" validate:"min=0"`
	Limit  int    `query:"limit" validate:"min=1,max=500"`
	Cursor string `query:"cursor"`
}

type UploadFileRequest struct {
	FilePath        string `validate:"required,filepath,min=1"`
	FileContent     []byte `validate:"required"`
	ClientHash      string
	ExpectedVersion *int
}

type FilePathQuery struct {
	Path string `query:"path" validate:"required,filepath,min=1"`
}

type DeleteFileRequest struct {
	FilePathQuery
	Version int `query:"version" validate:"gt=0"`
}

func (h *SyncHandler) parseGetChangesRequest(c *fiber.Ctx) (*GetChangesRequest, error) {
	req := &GetChangesRequest{
		Limit: 100,
	}
	if err := c.QueryParser(req); err != nil {
		return nil, err
	}

	if errs := h.validate.Validate(req); len(errs) > 0 {
		return nil, fmt.Errorf("validation failed: %v", errs)
	}

	return req, nil
}

func (h *SyncHandler) parseUploadFileRequest(c *fiber.Ctx) (*UploadFileRequest, error) {
	filePath := c.FormValue("filePath")

	fileHeader, err := c.FormFile("file")
	if err != nil {
		return nil, fmt.Errorf("file is required")
	}

	content, err := h.readFileContent(fileHeader)
	if err != nil {
		return nil, fmt.Errorf("failed to read file: %w", err)
	}

	var expectedVersion *int
	if versionStr := c.FormValue("expectedVersion"); versionStr != "" {
		v, err := strconv.Atoi(versionStr)
		if err != nil || v <= 0 {
			return nil, fmt.Errorf("expectedVersion must be a positive integer")
		}
		expectedVersion = &v
	}

	req := &UploadFileRequest{
		FilePath:        filePath,
		FileContent:     content,
		ClientHash:      c.Get("X-Content-Hash"),
		ExpectedVersion: expectedVersion,
	}

	if errs := h.validate.Validate(req); len(errs) > 0 {
		return nil, fmt.Errorf("validation failed: %v", errs)
	}

	return req, nil
}

func (h *SyncHandler) readFileContent(fileHeader *multipart.FileHeader) ([]byte, error) {
	file, err := fileHeader.Open()
	if err != nil {
		return nil, err
	}
	defer file.Close()

	return io.ReadAll(file)
}

func (h *SyncHandler) parseFilePathQuery(c *fiber.Ctx) (*FilePathQuery, error) {
	req := &FilePathQuery{}
	if err := c.QueryParser(req); err != nil {
		return nil, err
	}

	if errs := h.validate.Validate(req); len(errs) > 0 {
		return nil, fmt.Errorf("validation failed: %v", errs)
	}
	return req, nil
}

func (h *SyncHandler) parseVersionedFileQuery(c *fiber.Ctx) (*DeleteFileRequest, error) {
	req := &DeleteFileRequest{}
	if err := c.QueryParser(req); err != nil {
		return nil, err
	}

	if errs := h.validate.Validate(req); len(errs) > 0 {
		return nil, fmt.Errorf("validation failed: %v", errs)
	}
	return req, nil
}

func (h *SyncHandler) badRequest(c *fiber.Ctx, msg string) error {
	return c.Status(http.StatusBadRequest).JSON(NewHttpError[any](msg, nil))
}

func (h *SyncHandler) notFound(c *fiber.Ctx, msg string) error {
	return c.Status(http.StatusNotFound).JSON(NewHttpError[any](msg, nil))
}

func (h *SyncHandler) serverError(c *fiber.Ctx, err error, context string) error {
	log.Error().Str("type", fmt.Sprintf("%T", err)).Msg(context)
	return c.Status(http.StatusInternalServerError).JSON(NewHttpError[any]("sync operation failed", nil))
}

func (h *SyncHandler) handleError(c *fiber.Ctx, err error, context string) error {
	var versionErr *services.VersionMismatchError
	if errors.As(err, &versionErr) {
		return c.Status(http.StatusConflict).JSON(models.VersionConflictResponse{
			Error:         "version mismatch",
			Path:          versionErr.Path,
			ServerVersion: versionErr.ServerVersion,
			Deleted:       versionErr.Deleted,
		})
	}

	switch {
	case errors.Is(err, services.ErrAccountErased):
		return c.Status(http.StatusUnauthorized).JSON(NewHttpError[any](ErrAuthRequired, nil))
	case errors.Is(err, services.ErrWriteDeadlineExceeded):
		return c.Status(http.StatusServiceUnavailable).JSON(NewHttpError[any](services.ErrWriteDeadlineExceeded.Error(), nil))
	case errors.Is(err, services.ErrStaleSyncGeneration):
		return c.Status(http.StatusConflict).JSON(NewHttpError[any]("sync generation changed; review local files", nil))
	case errors.Is(err, services.ErrNoStorageQuota):
		return c.Status(http.StatusForbidden).JSON(NewHttpError[any]("no storage quota: active subscription required", nil))
	case errors.Is(err, services.ErrStorageQuotaExceeded):
		return c.Status(http.StatusRequestEntityTooLarge).JSON(NewHttpError[any](services.ErrStorageQuotaExceeded.Error(), nil))
	case errors.Is(err, services.ErrFileTooLarge):
		return c.Status(http.StatusRequestEntityTooLarge).JSON(NewHttpError[any]("file too large", nil))
	case errors.Is(err, services.ErrInvalidSyncCursor):
		return h.badRequest(c, "invalid sync cursor")
	case errors.Is(err, services.ErrHashMismatch):
		return h.badRequest(c, "hash mismatch")
	case errors.Is(err, services.ErrVersionMismatch):
		return c.Status(http.StatusConflict).JSON(NewHttpError[any]("version mismatch: file was modified", nil))
	default:
		return h.serverError(c, err, context)
	}
}

// GetChanges godoc
// @Summary      Get file changes
// @Description  Returns file changes since the specified timestamp
// @Tags         sync
// @Accept       json
// @Produce      json
// @Param        since query integer false "Unix timestamp in milliseconds for incremental sync"
// @Param        limit query int false "Maximum number of changes to return (default: 100, max: 500)"
// @Param        cursor query string false "Pagination cursor"
// @Success      200  {object}  HttpResponse[models.SyncChangesResponse, any]
// @Failure      400  {object}  HttpError[any]
// @Failure      401  {object}  HttpError[any]
// @Failure      500  {object}  HttpError[any]
// @Router       /sync/changes [get]
func (h *SyncHandler) GetChanges(c *fiber.Ctx) error {
	user := c.Locals("user").(*models.User)

	req, err := h.parseGetChangesRequest(c)
	if err != nil {
		return h.badRequest(c, err.Error())
	}

	c.Set("Cache-Control", "no-store")
	if h.syncService.HistoryEnabled() && c.Get("X-Sync-Protocol") == "2" {
		page, err := h.syncService.ChangesV2(user.ID, c.Get("X-Sync-Checkpoint"), req.Cursor, req.Limit)
		if err != nil {
			return h.handleError(c, err, "sync handler: get revisions")
		}
		return c.JSON(NewHttpResponse[*models.SyncChangesResponse, any](page, nil))
	}
	return h.legacyChanges(c, user, req)
}

func (h *SyncHandler) legacyChanges(c *fiber.Ctx, user *models.User, req *GetChangesRequest) error {
	since := time.UnixMilli(req.Since)

	var cursor *string
	if req.Cursor != "" {
		cursor = &req.Cursor
	}

	resp, err := h.syncService.GetChanges(user.ID, since, req.Limit, cursor)
	if err != nil {
		return h.handleError(c, err, "sync handler: get changes")
	}

	response := &models.SyncChangesResponse{
		Changes:    resp.Changes,
		Cursor:     resp.Cursor,
		HasMore:    resp.HasMore,
		ServerTime: resp.ServerTime,
	}

	return c.JSON(NewHttpResponse[*models.SyncChangesResponse, any](response, nil))
}

// UploadFile godoc
// @Summary      Upload a file
// @Description  Upload a file to sync storage with content-addressable deduplication
// @Tags         sync
// @Accept       multipart/form-data
// @Produce      json
// @Param        filePath formData string true "Relative file path"
// @Param        file formData file true "File content"
// @Param        expectedVersion formData int false "Expected version for optimistic locking"
// @Param        X-Content-Hash header string false "SHA-256 hash for verification"
// @Success      200  {object}  HttpResponse[models.FileUploadResponse, any]
// @Failure      400  {object}  HttpError[any]
// @Failure      401  {object}  HttpError[any]
// @Failure      409  {object}  models.VersionConflictResponse
// @Failure      413  {object}  HttpError[any]
// @Failure      500  {object}  HttpError[any]
// @Router       /sync/files [put]
func (h *SyncHandler) UploadFile(c *fiber.Ctx) error {
	user := c.Locals("user").(*models.User)

	req, err := h.parseUploadFileRequest(c)
	if err != nil {
		return h.badRequest(c, err.Error())
	}

	spaceLimit, _ := c.Locals(SpaceLimitKey).(int64)

	clientSocketID := c.Get(SocketIDHeader)
	result, err := h.syncService.UploadWithGeneration(c.Get(syncGenerationHeader), user.ID, req.FilePath, req.FileContent, req.ClientHash, spaceLimit, req.ExpectedVersion, clientSocketID)
	if err != nil {
		return h.handleError(c, err, "sync handler: upload")
	}

	return sendRevisionUpload(c, result)
}

// DownloadFile godoc
// @Summary      Download a file
// @Description  Download file content by path
// @Tags         sync
// @Produce      octet-stream
// @Param        path query string true "File path"
// @Success      200  {file}  binary
// @Header       200  {string} X-Content-Hash "SHA-256 hash of file content"
// @Header       200  {integer} X-File-Version "File version"
// @Failure      400  {object}  HttpError[any]
// @Failure      401  {object}  HttpError[any]
// @Failure      404  {object}  HttpError[any]
// @Failure      500  {object}  HttpError[any]
// @Router       /sync/files [get]
func (h *SyncHandler) DownloadFile(c *fiber.Ctx) error {
	user := c.Locals("user").(*models.User)

	query, err := h.parseFilePathQuery(c)
	if err != nil {
		return h.badRequest(c, err.Error())
	}

	content, metadata, err := h.syncService.DownloadFile(user.ID, query.Path)
	if errors.Is(err, services.ErrFileDeleted) {
		return sendDeletedFile(c, metadata.Version)
	}
	if err != nil {
		return h.handleError(c, err, "sync handler: download")
	}

	if metadata == nil {
		return h.notFound(c, "file not found")
	}

	return sendFileContent(c, metadata, content)
}

func sendDeletedFile(c *fiber.Ctx, version int) error {
	return c.Status(http.StatusNotFound).JSON(NewHttpError(services.ErrFileDeleted.Error(), fiber.Map{
		"deleted": true, "version": version,
	}))
}

func sendFileContent(c *fiber.Ctx, metadata *models.FileMetadata, content []byte) error {
	c.Set("Content-Type", "application/octet-stream")
	c.Set("X-Content-Hash", metadata.ContentHash)
	c.Set("X-File-Version", strconv.Itoa(metadata.Version))
	c.Set("X-File-Path", metadata.Path)
	c.Set("Content-Length", strconv.FormatInt(metadata.Size, 10))

	return c.Send(content)
}

// DeleteFile godoc
// @Summary      Delete a file
// @Description  Soft delete a file (creates tombstone for sync)
// @Tags         sync
// @Accept       json
// @Produce      json
// @Param        path query string true "File path"
// @Param        version query int true "Expected version for optimistic locking" minimum(1)
// @Success      200  {object}  HttpResponse[models.FileMetadata, any]
// @Failure      400  {object}  HttpError[any]
// @Failure      401  {object}  HttpError[any]
// @Failure      404  {object}  HttpError[any]
// @Failure      409  {object}  models.VersionConflictResponse
// @Failure      500  {object}  HttpError[any]
// @Router       /sync/files [delete]
func (h *SyncHandler) DeleteFile(c *fiber.Ctx) error {
	user := c.Locals("user").(*models.User)

	req, err := h.parseVersionedFileQuery(c)
	if err != nil {
		return h.badRequest(c, err.Error())
	}

	clientSocketID := c.Get(SocketIDHeader)
	metadata, err := h.syncService.DeleteWithGeneration(c.Get(syncGenerationHeader), user.ID, req.Path, &req.Version, clientSocketID)
	if err != nil {
		return h.handleError(c, err, "sync handler: delete")
	}

	if metadata == nil {
		return h.notFound(c, "file not found")
	}

	return c.JSON(NewHttpResponse[*models.FileMetadata, any](metadata, nil))
}

func RegisterSyncHandler(
	app fiber.Router,
	syncService *services.SyncService,
	authMiddleware func(*fiber.Ctx) error,
	accessMiddleware func(*fiber.Ctx) error,
	versionMiddleware func(*fiber.Ctx) error,
) {
	handler := &SyncHandler{
		syncService: syncService,
		validate:    NewValidator(),
	}

	app.Get("/sync/changes", authMiddleware, accessMiddleware, versionMiddleware, handler.GetChanges)
	app.Put("/sync/files", authMiddleware, accessMiddleware, versionMiddleware, handler.UploadFile)
	app.Get("/sync/files", authMiddleware, accessMiddleware, versionMiddleware, handler.DownloadFile)
	app.Delete("/sync/files", authMiddleware, accessMiddleware, versionMiddleware, handler.DeleteFile)
	if !syncService.HistoryEnabled() {
		return
	}
	group := app.Group("/sync", authMiddleware, accessMiddleware, versionMiddleware)
	handler.registerHistory(group)
	group.Put("/conflicts", withSyncUser(handler.uploadConflict))
	group.Get("/conflicts", withSyncUser(handler.downloadConflict))
	group.Post("/conflicts/resolve", withSyncUser(handler.resolveConflict))
	group.Get("/conflicts/decision", withSyncUser(handler.conflictDecision))
	if syncService.ResetEnabled() {
		handler.registerReset(group)
	}
}
