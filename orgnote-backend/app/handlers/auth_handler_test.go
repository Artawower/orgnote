package handlers

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"orgnote/app/models"
	"orgnote/app/services"
	"testing"
	"time"

	"github.com/gofiber/fiber/v2"
)

func setupTestApp(userMiddleware func(*fiber.Ctx) error) *fiber.App {
	app := fiber.New()
	if userMiddleware != nil {
		app.Use(userMiddleware)
	}
	return app
}

func withUser(user *models.User) func(*fiber.Ctx) error {
	return func(c *fiber.Ctx) error {
		c.Locals("user", user)
		return c.Next()
	}
}

func withoutUser() func(*fiber.Ctx) error {
	return func(c *fiber.Ctx) error {
		return c.Next()
	}
}

func assertUnauthorizedResponse(t *testing.T, resp *http.Response) {
	t.Helper()
	defer resp.Body.Close()

	if resp.StatusCode != fiber.StatusUnauthorized {
		t.Errorf("expected status 401, got %d", resp.StatusCode)
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("failed to read response body: %v", err)
	}

	var httpErr HttpError[any]
	if err := json.Unmarshal(body, &httpErr); err != nil {
		t.Fatalf("failed to parse response: %v", err)
	}

	if httpErr.Message != ErrAuthRequired {
		t.Errorf("expected message %q, got %q", ErrAuthRequired, httpErr.Message)
	}
}

func TestCreateToken_ReturnsUnauthorizedWhenNoUser(t *testing.T) {
	app := setupTestApp(withoutUser())

	handler := &AuthHandler{}
	app.Post("/auth/token", handler.CreateToken)

	req := httptest.NewRequest("POST", "/auth/token", nil)
	resp, err := app.Test(req)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	assertUnauthorizedResponse(t, resp)
}

func TestDeleteToken_ReturnsUnauthorizedWhenNoUser(t *testing.T) {
	app := setupTestApp(withoutUser())

	handler := &AuthHandler{}
	app.Delete("/auth/token/:tokenId", handler.DeleteToken)

	req := httptest.NewRequest("DELETE", "/auth/token/some-token-id", nil)
	resp, err := app.Test(req)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	assertUnauthorizedResponse(t, resp)
}

func TestGetAPITokens_ReturnsUnauthorizedWhenNoUser(t *testing.T) {
	app := setupTestApp(withoutUser())

	handler := &AuthHandler{}
	app.Get("/auth/api-tokens", handler.GetAPITokens)

	req := httptest.NewRequest("GET", "/auth/api-tokens", nil)
	resp, err := app.Test(req)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	assertUnauthorizedResponse(t, resp)
}

func TestDeleteUserAccount_ReturnsUnauthorizedWhenNoUser(t *testing.T) {
	app := setupTestApp(withoutUser())

	handler := &AuthHandler{}
	app.Delete("/auth/account", handler.DeleteUserAccount)

	req := httptest.NewRequest("DELETE", "/auth/account", nil)
	resp, err := app.Test(req)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	assertUnauthorizedResponse(t, resp)
}

func TestSubscribe_ReturnsUnauthorizedWhenNoUser(t *testing.T) {
	app := setupTestApp(withoutUser())

	handler := &AuthHandler{}
	app.Post("/auth/subscribe", handler.Subscribe)

	req := httptest.NewRequest("POST", "/auth/subscribe", nil)
	resp, err := app.Test(req)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	assertUnauthorizedResponse(t, resp)
}

func TestCreateToken_ReturnsUnauthorizedWhenUserIsNil(t *testing.T) {
	app := setupTestApp(withUser(nil))

	handler := &AuthHandler{}
	app.Post("/auth/token", handler.CreateToken)

	req := httptest.NewRequest("POST", "/auth/token", nil)
	resp, err := app.Test(req)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	assertUnauthorizedResponse(t, resp)
}

type fakeEraser struct {
	err    error
	token  string
	called bool
}

func (f *fakeEraser) Request(_ *models.User, token string, _ time.Time) error {
	f.called, f.token = true, token
	return f.err
}

func deleteAccount(t *testing.T, eraser *fakeEraser, bearer string) int {
	t.Helper()
	app := setupTestApp(withUser(&models.User{Token: "sign-in-token"}))
	app.Delete("/auth/account", (&AuthHandler{erasure: eraser}).DeleteUserAccount)
	req := httptest.NewRequest("DELETE", "/auth/account", nil)
	req.Header.Set("Authorization", "Bearer "+bearer)
	resp, err := app.Test(req)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	return resp.StatusCode
}

func TestDeleteUserAccount_AcceptsErasureForTheSignInToken(t *testing.T) {
	eraser := &fakeEraser{}
	if status := deleteAccount(t, eraser, "sign-in-token"); status != fiber.StatusAccepted {
		t.Fatalf("expected 202, got %d", status)
	}
	if eraser.token != "sign-in-token" {
		t.Fatal("the presented bearer must be passed to the erasure check")
	}
}

func TestDeleteUserAccount_MapsReauthRequiredTo403(t *testing.T) {
	eraser := &fakeEraser{err: services.ErrReauthRequired}
	if status := deleteAccount(t, eraser, "api-token"); status != fiber.StatusForbidden {
		t.Fatalf("expected 403, got %d", status)
	}
	if !eraser.called || eraser.token != "api-token" {
		t.Fatal("the API token must reach the erasure check, which rejects it")
	}
}

func TestDeleteUserAccount_ReportsFailureToStartErasure(t *testing.T) {
	eraser := &fakeEraser{err: errors.New("mongo unavailable")}
	if status := deleteAccount(t, eraser, "sign-in-token"); status != fiber.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", status)
	}
}

func TestDeleteUserAccount_Returns503WhileErasureIsDisabled(t *testing.T) {
	eraser := &fakeEraser{err: services.ErrErasureUnavailable}
	if status := deleteAccount(t, eraser, "sign-in-token"); status != fiber.StatusServiceUnavailable {
		t.Fatalf("expected 503, got %d", status)
	}
}
