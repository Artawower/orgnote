package handlers

import (
	"net/http"
	"net/http/httptest"
	"orgnote/app/services"
	"testing"

	"github.com/gofiber/fiber/v2"
)

func TestSyncHandleError_MapsTheErasureFenceAndWriteDeadline(t *testing.T) {
	cases := map[error]int{
		services.ErrAccountErased:         http.StatusUnauthorized,
		services.ErrWriteDeadlineExceeded: http.StatusServiceUnavailable,
	}
	for err, status := range cases {
		app := fiber.New()
		app.Get("/", func(c *fiber.Ctx) error { return (&SyncHandler{}).handleError(c, err, "test") })
		resp, testErr := app.Test(httptest.NewRequest(http.MethodGet, "/", nil))
		if testErr != nil {
			t.Fatal(testErr)
		}
		resp.Body.Close()
		if resp.StatusCode != status {
			t.Fatalf("%v: expected %d, got %d", err, status, resp.StatusCode)
		}
	}
}
