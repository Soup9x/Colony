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
	"github.com/soup9x/colony/agent/internal/transport"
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
		if req.AgentID != "" || req.Credential != "" {
			t.Errorf("a first enrollment sent a credential: %+v", req)
		}
		_, _ = w.Write([]byte(`{"agentId":"ag_1","credential":"cred"}`))
	}))
	defer srv.Close()

	cfg, err := Enroll(context.Background(), srv.URL, pin(srv), "tok", "1.0.0", true, false, nil)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.AgentID != "ag_1" || cfg.Credential != "cred" || !cfg.AllowActions || cfg.Fingerprint != pin(srv) {
		t.Fatalf("unexpected config %+v", cfg)
	}
	_, err = Enroll(context.Background(), srv.URL, pin(srv), "wrong", "1.0.0", false, false, nil)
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
	_, err := Enroll(context.Background(), srv.URL, hex.EncodeToString(sum[:]), "cet_x", "1.0.0", false, false, nil)
	if !errors.Is(err, ErrTokenRejected) {
		t.Fatalf("got %v, want ErrTokenRejected", err)
	}
}

// Installing again on an enrolled host sends the saved credential, so Colony can keep the
// same agent; but never to a different Colony.
func TestEnrollAgainSendsSavedCredential(t *testing.T) {
	var got EnrollRequest
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = EnrollRequest{}
		_ = json.NewDecoder(r.Body).Decode(&got)
		_, _ = w.Write([]byte(`{"agentId":"ag_1","credential":"cred"}`))
	}))
	defer srv.Close()
	prev := &config.Config{Server: srv.URL, AgentID: "ag_1", Credential: "cred"}
	cfg, err := Enroll(context.Background(), srv.URL, pin(srv), "tok2", "1.1.0", false, false, prev)
	if err != nil {
		t.Fatal(err)
	}
	if got.AgentID != "ag_1" || got.Credential != "cred" || cfg.AgentID != "ag_1" {
		t.Fatalf("request = %+v, config = %+v", got, cfg)
	}
	other := &config.Config{Server: "https://other.example:8080", AgentID: "ag_9", Credential: "secret"}
	if _, err := Enroll(context.Background(), srv.URL, pin(srv), "tok3", "1.1.0", false, false, other); err != nil {
		t.Fatal(err)
	}
	if got.AgentID != "" || got.Credential != "" {
		t.Fatalf("sent another Colony's credential: %+v", got)
	}
}

// After a rolled-back update the hello names the failed version, and the note is dropped
// once Colony has answered.
func TestHelloReportsRolledBackUpdate(t *testing.T) {
	cleared := make(chan struct{}, 1)
	hello, _ := updateStatus(t, &Runner{
		UpdatesOff:       "off",
		FailedUpdate:     func() (string, string, bool) { return "2.0.0", "rolled back to 1.0.0: it didn't reconnect", true },
		FailedUpdateSent: func() { cleared <- struct{}{} },
	})
	f, _ := hello["failedUpdate"].(map[string]any)
	if f["version"] != "2.0.0" || !strings.Contains(fmt.Sprint(f["error"]), "rolled back") {
		t.Fatalf("hello = %v", hello)
	}
	select {
	case <-cleared:
	default:
		t.Fatal("the rollback note wasn't cleared after Colony answered")
	}
	hello, _ = updateStatus(t, &Runner{UpdatesOff: "off"})
	if _, ok := hello["failedUpdate"]; ok {
		t.Fatalf("hello = %v", hello)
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

// A collector the host leaves to Colony is offered in optIn, not among the collectors: a
// Colony from before that must not take it as turned on.
func TestHelloKeepsAutoCollectorsApart(t *testing.T) {
	r := &Runner{
		Config:     &config.Config{},
		Collectors: []collectors.Collector{&collectors.Speedtest{}, &collectors.Disks{}},
		OptIn:      []protocol.OptInCollector{{Name: "speedtest", Version: 1}, {Name: "disks", On: true}},
	}
	h := r.hello()
	if len(h.Collectors) != 1 || h.Collectors[0].Name != "disks" || len(h.OptIn) != 2 {
		t.Fatalf("hello = %+v", h)
	}
}

// What Cloudflare (Access, bot protection) answers in Colony's place must not read as "revoked"
// or as an odd enrollment.
func TestSomethingInFrontOfColony(t *testing.T) {
	for name, answer := range map[string]http.HandlerFunc{
		"blocked": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/plain; charset=UTF-8")
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte("error code: 1010"))
		},
		"challenge": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/html; charset=UTF-8")
			w.Header().Set("Cf-Mitigated", "challenge")
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte("<!DOCTYPE html><title>Just a moment...</title>"))
		},
		"sign-in page": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html>Sign in</html>"))
		},
		"sign-in redirect": func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "https://team.cloudflareaccess.example/login", http.StatusFound)
		},
	} {
		t.Run(name, func(t *testing.T) {
			srv := httptest.NewTLSServer(answer)
			defer srv.Close()
			r := &Runner{
				Config: &config.Config{Server: srv.URL, Fingerprint: pin(srv), AgentID: "x", Credential: "y"},
				Log:    quiet(),
			}
			if err := r.session(context.Background()); !errors.Is(err, transport.ErrNotColony) || errors.Is(err, errRejected) {
				t.Errorf("session: got %v, want ErrNotColony", err)
			}
			_, err := Enroll(context.Background(), srv.URL, pin(srv), "tok", "1.0.0", false, false, nil)
			if !errors.Is(err, transport.ErrNotColony) {
				t.Errorf("enroll: got %v, want ErrNotColony", err)
			}
		})
	}
}
