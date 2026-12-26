package handlers

import (
	"orgnote/app/models"
	"orgnote/app/repositories"
	"orgnote/app/services"

	"github.com/gofiber/fiber/v2"
)

type resolutionQuery struct {
	FilePathQuery
	Version *int   `query:"version" validate:"required,min=0"`
	ID      string `query:"id" validate:"required,sha256"`
	Outcome string `query:"outcome" validate:"required"`
}

func (h *SyncHandler) resolveConflict(c *fiber.Ctx, user *models.User) error {
	var q resolutionQuery
	if c.QueryParser(&q) != nil || len(h.validate.Validate(&q)) != 0 {
		return h.badRequest(c, "invalid conflict resolution")
	}
	limit, _ := c.Locals(SpaceLimitKey).(int64)
	change := repositories.SyncMutation{
		Owner: user.ID, Generation: c.Get(syncGenerationHeader), Path: q.Path,
		Expected: q.Version, Limit: limit, Delete: q.Outcome == "deleted",
	}
	if !change.Delete {
		change.Hash = q.Outcome
	}
	req := services.ConflictResolution{ID: q.ID, Change: change, Socket: c.Get(SocketIDHeader)}
	receipt, err := h.syncService.ResolveConflict(req, c.BodyRaw())
	if err != nil {
		return h.handleError(c, err, "sync handler: resolve conflict")
	}
	return c.JSON(receipt)
}

func (h *SyncHandler) conflictDecision(c *fiber.Ctx, user *models.User) error {
	key := repositories.ResolutionKey{Owner: user.ID, Generation: c.Get(syncGenerationHeader), ID: c.Query("id")}
	if len(key.ID) != 64 {
		return h.badRequest(c, "missing conflict id")
	}
	receipt, err := h.syncService.ConflictDecision(key)
	if err != nil {
		return h.handleError(c, err, "sync handler: read decision")
	}
	if receipt == nil {
		return c.SendStatus(fiber.StatusNoContent)
	}
	return c.JSON(receipt)
}
