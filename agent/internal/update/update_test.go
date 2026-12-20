package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/soup9x/colony/agent/internal/protocol"
)

func quiet() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

func setup(t *testing.T) (exe string, srv *httptest.Server, sum string) {
	t.Helper()
	exe = filepath.Join(t.TempDir(), "colony-agent")
	if err := os.WriteFile(exe, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	body := []byte("new build")
	h := sha256.Sum256(body)
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(body) }))
	t.Cleanup(srv.Close)
	return exe, srv, hex.EncodeToString(h[:])
}

func read(t *testing.T, p string) string {
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestApplyVerifiesAndSwaps(t *testing.T) {
	exe, srv, sum := setup(t)
	u := &Updater{log: quiet(), exe: exe}
	offer := signed(t, protocol.UpdateOffer{Version: "2.0.0", URL: "/agent/download/linux/amd64", SHA256: sum})

	bad := offer
	bad.SHA256 = "00" + sum[2:]
	if err := u.Apply(context.Background(), srv.Client(), srv.URL, bad); err == nil {
		t.Fatal("accepted a checksum mismatch")
	}
	if read(t, exe) != "old" {
		t.Fatal("binary changed after a failed update")
	}
	elsewhere := offer
	elsewhere.URL = "https://evil.example/agent"
	if err := u.Apply(context.Background(), srv.Client(), srv.URL, elsewhere); err == nil {
		t.Fatal("accepted an update from outside /agent/download")
	}

	if err := u.Apply(context.Background(), srv.Client(), srv.URL, offer); err != nil {
		t.Fatal(err)
	}
	if read(t, exe) != "new build" || read(t, exe+".old") != "old" {
		t.Fatal("binary not swapped")
	}
	if _, err := os.Stat(markerPath(exe)); err != nil {
		t.Fatal("no update marker")
	}
}

func TestRollbackWithoutConfirm(t *testing.T) {
	exe, srv, sum := setup(t)
	u := &Updater{log: quiet(), exe: exe}
	if err := u.Apply(context.Background(), srv.Client(), srv.URL, signed(t, protocol.UpdateOffer{Version: "2.0.0", URL: "/agent/download/x/y", SHA256: sum})); err != nil {
		t.Fatal(err)
	}
	restarted := make(chan struct{})
	watchAt(quiet(), exe, 50*time.Millisecond, func() { close(restarted) })
	select {
	case <-restarted:
	case <-time.After(5 * time.Second):
		t.Fatal("no rollback")
	}
	if read(t, exe) != "old" {
		t.Fatal("old binary not restored")
	}
	if _, err := os.Stat(markerPath(exe)); !os.IsNotExist(err) {
		t.Fatal("marker left behind")
	}
	// The rollback leaves a note for Colony, which the next update clears.
	v, why, ok := failedAt(exe)
	if !ok || v != "2.0.0" || !strings.Contains(why, "didn't reconnect") {
		t.Fatalf("rollback note = %q, %q, %v", v, why, ok)
	}
	if err := u.Apply(context.Background(), srv.Client(), srv.URL, signed(t, protocol.UpdateOffer{Version: "2.0.1", URL: "/agent/download/x/y", SHA256: sum})); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := failedAt(exe); ok {
		t.Fatal("the rollback note outlived the next update")
	}
}

func TestConfirmKeepsUpdate(t *testing.T) {
	exe, srv, sum := setup(t)
	u := &Updater{log: quiet(), exe: exe}
	if err := u.Apply(context.Background(), srv.Client(), srv.URL, signed(t, protocol.UpdateOffer{Version: "2.0.0", URL: "/agent/download/x/y", SHA256: sum})); err != nil {
		t.Fatal(err)
	}
	watchAt(quiet(), exe, 200*time.Millisecond, func() { t.Error("rolled back after confirm") })
	Confirm(quiet())
	time.Sleep(400 * time.Millisecond)
	if read(t, exe) != "new build" {
		t.Fatal("update undone")
	}
	if _, err := os.Stat(exe + ".old"); !os.IsNotExist(err) {
		t.Fatal(".old not cleaned up")
	}
}

func TestCrashLoopRollsBack(t *testing.T) {
	exe, srv, sum := setup(t)
	u := &Updater{log: quiet(), exe: exe}
	if err := u.Apply(context.Background(), srv.Client(), srv.URL, signed(t, protocol.UpdateOffer{Version: "2.0.0", URL: "/agent/download/x/y", SHA256: sum})); err != nil {
		t.Fatal(err)
	}
	restarts := 0
	for i := 0; i <= maxStarts; i++ {
		watchAt(quiet(), exe, time.Hour, func() { restarts++ })
		watch.Lock()
		if watch.timer != nil {
			watch.timer.Stop()
			watch.timer = nil
		}
		watch.Unlock()
	}
	if restarts != 1 || read(t, exe) != "old" {
		t.Fatalf("restarts=%d binary=%q; want rollback on start %d", restarts, read(t, exe), maxStarts+1)
	}
	if v, why, ok := failedAt(exe); !ok || v != "2.0.0" || !strings.Contains(why, "failing to start") {
		t.Fatalf("rollback note = %q, %q, %v", v, why, ok)
	}
}
