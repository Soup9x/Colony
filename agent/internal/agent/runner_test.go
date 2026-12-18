package agent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/soup9x/colony/agent/internal/collectors"
	"github.com/soup9x/colony/agent/internal/config"
	"github.com/soup9x/colony/agent/internal/protocol"
	"github.com/soup9x/colony/agent/internal/update"
)

func pin(srv *httptest.Server) string {
	sum := sha256.Sum256(srv.Certificate().Raw)
	return hex.EncodeToString(sum[:])
}

func quiet() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

func TestEnroll(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req EnrollRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		if r.URL.Path != "/agent/enroll" || req.Token != "tok" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"invalid_token","message":"That enrollment token is invalid or expired."}`))
			return
		}
		_, _ = w.Write([]byte(`{"agentId":"ag_1","credential":"cred"}`))
	}))
	defer srv.Close()

	cfg, err := Enroll(context.Background(), srv.URL, pin(srv), "tok", "1.0.0", true, false)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.AgentID != "ag_1" || cfg.Credential != "cred" || !cfg.AllowActions || cfg.Fingerprint != pin(srv) {
		t.Fatalf("unexpected config %+v", cfg)
	}
	_, err = Enroll(context.Background(), srv.URL, pin(srv), "wrong", "1.0.0", false, false)
	if err == nil || err.Error() != "Colony refused the enrollment: That enrollment token is invalid or expired." {
		t.Fatalf("got %v", err)
	}
}

// A fake Colony: checks the credential, reads hello, turns heartbeat on, sends an action
// request, and reports what came back.
func TestSessionHeartbeatAndReadOnly(t *testing.T) {
	type got struct {
		hello  map[string]any
		sample map[string]any
		result map[string]any
	}
	done := make(chan got, 1)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer ag_1.cred" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer c.CloseNow()
		ctx := r.Context()
		var g got
		_ = wsjson.Read(ctx, c, &g.hello)
		_ = wsjson.Write(ctx, c, map[string]any{"type": "config", "agentId": "ag_1", "compatible": true,
			"collectors": map[string]any{"heartbeat": map[string]any{"intervalSec": 30}}})
		_ = wsjson.Read(ctx, c, &g.sample)
		_ = wsjson.Write(ctx, c, map[string]any{"type": "action.request", "id": "r1", "collector": "heartbeat", "action": "reboot"})
		_ = wsjson.Read(ctx, c, &g.result)
		done <- g
		c.Close(websocket.StatusNormalClosure, "")
	}))
	defer srv.Close()

	r := &Runner{
		Config:     &config.Config{Server: srv.URL, Fingerprint: pin(srv), AgentID: "ag_1", Credential: "cred"},
		Version:    "1.2.3",
		Platform:   "test",
		Collectors: []collectors.Collector{&collectors.Heartbeat{AgentVersion: "1.2.3", Started: time.Now()}},
		Log:        quiet(),
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	go func() { _ = r.session(ctx) }()

	var g got
	select {
	case g = <-done:
	case <-ctx.Done():
		t.Fatal("timed out")
	}
	if g.hello["type"] != "hello" || g.hello["protocol"] != float64(1) || g.hello["version"] != "1.2.3" || g.hello["allowActions"] != false {
		t.Errorf("hello = %v", g.hello)
	}
	if g.sample["type"] != "sample" || g.sample["collector"] != "heartbeat" {
		t.Errorf("sample = %v", g.sample)
	}
	data, _ := g.sample["data"].(map[string]any)
	if data["agentVersion"] != "1.2.3" || data["hostname"] == "" {
		t.Errorf("heartbeat data = %v", data)
	}
	if g.result["type"] != "action.result" || g.result["id"] != "r1" || g.result["ok"] != false {
		t.Errorf("action result = %v (a read-only agent must refuse)", g.result)
	}
}

func TestSessionRejected(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer srv.Close()
	r := &Runner{
		Config: &config.Config{Server: srv.URL, Fingerprint: pin(srv), AgentID: "x", Credential: "y"},
		Log:    quiet(),
	}
	if err := r.session(context.Background()); !errors.Is(err, errRejected) {
		t.Fatalf("got %v, want errRejected", err)
	}
}

func TestSessionWrongPin(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer srv.Close()
	r := &Runner{
		Config: &config.Config{Server: srv.URL, Fingerprint: "00" + pin(srv)[2:], AgentID: "x", Credential: "y"},
		Log:    quiet(),
	}
	if err := r.session(context.Background()); err == nil {
		t.Fatal("connected despite a wrong certificate pin")
	}
}

// A used or expired code is told apart from other refusals, so `install` can keep a saved
// enrollment when the same command is run again after a failed install.
func TestEnrollUsedToken(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":"agent_invalid_token","message":"That enrollment code is invalid, used or expired."}`))
	}))
	defer srv.Close()
	sum := sha256.Sum256(srv.Certificate().Raw)
	_, err := Enroll(context.Background(), srv.URL, hex.EncodeToString(sum[:]), "cet_x", "1.0.0", false, false)
	if !errors.Is(err, ErrTokenRejected) {
		t.Fatalf("got %v, want ErrTokenRejected", err)
	}
}

type rejectingUpdater struct{}

func (rejectingUpdater) Apply(context.Context, *http.Client, string, protocol.UpdateOffer) error {
	return fmt.Errorf("%w: the offered build 9.9.9 isn't signed", update.ErrRejected)
}

// updateStatus runs a session against a fake Colony that offers an update and returns the
// hello and the update.status the agent answers with.
func updateStatus(t *testing.T, r *Runner) (hello, status map[string]any) {
	t.Helper()
	done := make(chan [2]map[string]any, 1)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		c, err := websocket.Accept(w, req, nil)
		if err != nil {
			return
		}
		defer c.CloseNow()
		ctx := req.Context()
		var h, st map[string]any
		_ = wsjson.Read(ctx, c, &h)
		_ = wsjson.Write(ctx, c, map[string]any{"type": "config", "agentId": "ag_1", "compatible": true, "collectors": map[string]any{}})
		_ = wsjson.Write(ctx, c, map[string]any{"type": "update.offer", "version": "9.9.9", "url": "/agent/download/linux/amd64", "sha256": strings.Repeat("a", 64)})
		for st["type"] != "update.status" || st["state"] == "downloading" {
			st = nil
			if err := wsjson.Read(ctx, c, &st); err != nil {
				break
			}
		}
		done <- [2]map[string]any{h, st}
	}))
	defer srv.Close()
	r.Config = &config.Config{Server: srv.URL, Fingerprint: pin(srv), AgentID: "ag_1", Credential: "cred"}
	r.Version, r.Platform, r.Log = "1.0.0", "test", quiet()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	go func() { _ = r.session(ctx) }()
	select {
	case g := <-done:
		return g[0], g[1]
	case <-ctx.Done():
		t.Fatal("timed out")
	}
	return nil, nil
}

func TestUpdateRejectedIsReported(t *testing.T) {
	hello, st := updateStatus(t, &Runner{Updater: rejectingUpdater{}})
	if hello["canUpdate"] != true || hello["selfUpdate"] != true {
		t.Errorf("hello = %v", hello)
	}
	if st["state"] != "rejected" || !strings.Contains(fmt.Sprint(st["error"]), "isn't signed") {
		t.Fatalf("status = %v", st)
	}
}

func TestSelfUpdateOffOnHost(t *testing.T) {
	hello, st := updateStatus(t, &Runner{UpdatesOff: "self-update is off on this domain controller", DomainController: true})
	if hello["canUpdate"] != false || hello["selfUpdate"] != false || hello["domainController"] != true {
		t.Errorf("hello = %v", hello)
	}
	if st["state"] != "skipped" || st["error"] != "self-update is off on this domain controller" {
		t.Fatalf("status = %v", st)
	}
}
