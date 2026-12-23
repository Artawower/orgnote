package handlers

import (
	"encoding/json"
	"orgnote/app/repositories"
	"orgnote/app/services"

	"github.com/gofiber/fiber/v2"
)

func (h *SyncHandler) registerReset(router fiber.Router) {
	router.Post("/reset/preview", h.resetEndpoint(h.previewReset))
	router.Post("/reset/confirm", h.resetEndpoint(h.confirmReset))
}

func (h *SyncHandler) resetEndpoint(action func(*fiber.Ctx, repositories.SyncReset) error) fiber.Handler {
	return func(c *fiber.Ctx) error {
		c.Set("Cache-Control", "no-store")
		user, ok := getUserFromContext(c)
		if !ok || user.ID.IsZero() {
			return c.Status(fiber.StatusUnauthorized).JSON(NewHttpError[any](ErrAuthRequired, nil))
		}
		generation := c.Get("X-Sync-Generation")
		if generation == "" {
			return h.handleError(c, services.ErrStaleSyncGeneration, "sync handler: reset")
		}
		return action(c, repositories.SyncReset{Owner: user.ID, Generation: generation})
	}
}

func (h *SyncHandler) previewReset(c *fiber.Ctx, request repositories.SyncReset) error {
	preview, err := h.syncService.PreviewReset(request)
	if err != nil {
		return h.handleError(c, err, "sync handler: preview reset")
	}
	return c.JSON(NewHttpResponse[*repositories.SyncResetPreview, any](preview, nil))
}

func (h *SyncHandler) confirmReset(c *fiber.Ctx, request repositories.SyncReset) error {
	var body struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(c.Body(), &body); err != nil || body.Token == "" {
		return h.badRequest(c, "reset preview token required")
	}
	request.Token = body.Token
	result, err := h.syncService.ConfirmReset(request)
	if err != nil {
		return h.handleError(c, err, "sync handler: confirm reset")
	}
	return c.JSON(NewHttpResponse[*repositories.SyncResetResult, any](result, nil))
}
