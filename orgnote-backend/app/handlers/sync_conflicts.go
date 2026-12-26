package handlers

import (
	"errors"
	"orgnote/app/models"
	"orgnote/app/repositories"
	"orgnote/app/services"

	"github.com/gofiber/fiber/v2"
)

func (h *SyncHandler) uploadConflict(c *fiber.Ctx, user *models.User) error {
	body := c.BodyRaw()
	data, ok := parseConflictPacket(body)
	if !ok || len(h.validate.Validate(&data)) != 0 {
		return h.badRequest(c, "invalid conflict record")
	}
	if data.Generation != c.Get(syncGenerationHeader) {
		return h.badRequest(c, "invalid generation")
	}
	limit, _ := c.Locals(SpaceLimitKey).(int64)
	record := repositories.SyncConflict{
		Generation:      data.Generation,
		SyncConflictRef: models.SyncConflictRef{ID: data.ID, Path: data.Path},
	}
	req := services.ConflictUpload{
		Owner: user.ID, Limit: limit, Socket: c.Get(SocketIDHeader), Record: record,
	}
	if err := h.syncService.UploadConflict(req, body); err != nil {
		if errors.Is(err, repositories.ErrConflictClosed) {
			return c.SendStatus(fiber.StatusGone)
		}
		return h.handleError(c, err, "sync handler: pin conflict")
	}
	return c.SendStatus(fiber.StatusNoContent)
}

func (h *SyncHandler) downloadConflict(c *fiber.Ctx, user *models.User) error {
	content, err := h.syncService.DownloadConflict(user.ID, c.Get(syncGenerationHeader), c.Query("id"))
	if errors.Is(err, services.ErrFileNotFound) {
		return h.notFound(c, "conflict not found")
	}
	if err != nil {
		return h.handleError(c, err, "sync handler: download conflict")
	}
	c.Set("Content-Type", "application/octet-stream")
	return c.Send(content)
}
