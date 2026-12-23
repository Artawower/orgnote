package handlers

import (
	"net/http"
	"net/http/httptest"
	"orgnote/app/models"
	"orgnote/app/services"
	"testing"

	"github.com/gofiber/fiber/v2"
	"go.mongodb.org/mongo-driver/bson/primitive"
)

func TestSyncHistoryDisabled(t *testing.T) {
	app := fiber.New()
	RegisterSyncHandler(app, &services.SyncService{}, passthrough, passthrough, passthrough)
	checkHistoryStatus(t, app, http.MethodGet, "/sync/history?path=test.txt", http.StatusNotFound)
	checkHistoryStatus(t, app, http.MethodGet, "/sync/history/download?path=test.txt&version=1", http.StatusNotFound)
	checkHistoryStatus(t, app, http.MethodPost, "/sync/history/restore?path=test.txt&version=1&expectedVersion=2", http.StatusNotFound)
}

func TestSyncHistoryRequiresAccount(t *testing.T) {
	app := fiber.New()
	handler := &SyncHandler{}
	handler.registerHistory(app.Group("/sync"))
	checkHistoryStatus(t, app, http.MethodGet, "/sync/history?path=test", http.StatusUnauthorized)
	checkHistoryStatus(t, app, http.MethodGet, "/sync/history/download?path=test&version=1", http.StatusUnauthorized)
	checkHistoryStatus(t, app, http.MethodPost, "/sync/history/restore?path=test&version=1&expectedVersion=2", http.StatusUnauthorized)
}

func TestSyncHistoryRejectsInvalidRequestsBeforeAccess(t *testing.T) {
	app := fiber.New()
	app.Use(func(c *fiber.Ctx) error {
		c.Locals("user", &models.User{ID: primitive.NewObjectID()})
		return c.Next()
	})
	handler := &SyncHandler{validate: NewValidator()}
	handler.registerHistory(app.Group("/sync"))
	for _, query := range []string{"", "path=../test", "path=test&limit=501", "path=test&before=-1"} {
		checkHistoryStatus(t, app, http.MethodGet, "/sync/history?"+query, http.StatusBadRequest)
	}
	checkHistoryStatus(t, app, http.MethodGet, "/sync/history/download?path=test&version=0", http.StatusBadRequest)
	const restore = "/sync/history/restore?path=test&version=1"
	for _, query := range []string{"", "&expectedVersion=-1", "&expectedVersion=0", "&expectedVersion=bad"} {
		checkHistoryStatus(t, app, http.MethodPost, restore+query, http.StatusBadRequest)
	}
	checkHistoryStatus(t, app, http.MethodPost, restore+"&expectedVersion=2", http.StatusConflict)
}

func checkHistoryStatus(t *testing.T, app *fiber.App, method, url string, want int) {
	t.Helper()
	resp, err := app.Test(httptest.NewRequest(method, url, nil))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != want {
		t.Fatalf("%s %s: got %d, want %d", method, url, resp.StatusCode, want)
	}
}
