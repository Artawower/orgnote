package handlers

import (
	"net/http"
	"net/http/httptest"
	"orgnote/app/models"
	"strings"
	"testing"

	"github.com/gofiber/fiber/v2"
	"go.mongodb.org/mongo-driver/bson/primitive"
)

type resetTestCase struct {
	path             string
	user             *models.User
	generation, body string
	status           int
}

func TestResetRejectsInvalidRequestsBeforeStorage(t *testing.T) {
	user := &models.User{ID: primitive.NewObjectID()}
	tests := []resetTestCase{
		{"preview", nil, "current", "", http.StatusUnauthorized},
		{"confirm", &models.User{}, "current", `{"token":"fake"}`, http.StatusUnauthorized},
		{"preview", user, "", "", http.StatusConflict},
		{"confirm", user, "", `{"token":"fake"}`, http.StatusConflict},
		{"confirm", user, "current", "{", http.StatusBadRequest},
		{"confirm", user, "current", `{}`, http.StatusBadRequest},
		{"confirm", user, "current", `{"token":false}`, http.StatusBadRequest},
	}
	for _, test := range tests {
		checkResetResponse(t, test)
	}
}

func checkResetResponse(t *testing.T, test resetTestCase) {
	t.Helper()
	app := fiber.New()
	group := app.Group("/sync", func(c *fiber.Ctx) error {
		c.Locals("user", test.user)
		return c.Next()
	})
	new(SyncHandler).registerReset(group)
	req := httptest.NewRequest(http.MethodPost, "/sync/reset/"+test.path, strings.NewReader(test.body))
	req.Header.Set("X-Sync-Generation", test.generation)
	resp, err := app.Test(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != test.status {
		t.Errorf("%s: status %d, want %d", test.path, resp.StatusCode, test.status)
	}
}
