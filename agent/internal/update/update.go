// Package update replaces the agent binary with a build offered by Colony: check that it is
// newer and signed by a release key (signature.go), download it from Colony itself, verify
// the SHA-256 and the signature, swap the file (rename-in-place also works on Windows),
// then exit so the service manager starts the new binary. A marker file next to the binary
// records the pending update. If the new build doesn't reconnect to Colony within the grace
// period, or keeps crashing on start, the old binary is put back, and a note next to the
// binary tells Colony at the next connection, so it doesn't offer the same build again at once.
package update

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
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/soup9x/colony/agent/internal/protocol"
)

const (
	// Grace is how long a new build has to reconnect before it is rolled back.
	Grace = 2 * time.Minute
	// maxStarts: a build that starts this many times without reconnecting is rolled back.
	maxStarts = 3
	maxSize   = 100 << 20
)

// The platform signatures are checked for (tests replace them).
var goos, goarch = runtime.GOOS, runtime.GOARCH

// Updater swaps the running executable.
type Updater struct {
	log *slog.Logger
	// exe overrides the executable path (tests).
	exe string
}

// New returns an Updater for the running executable.
func New(log *slog.Logger) *Updater { return &Updater{log: log} }

type marker struct {
	From   string    `json:"from"`
	To     string    `json:"to"`
	At     time.Time `json:"at"`
	Starts int       `json:"starts"`
}

func executable(override string) (string, error) {
	if override != "" {
		return override, nil
	}
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.EvalSymlinks(exe)
}

func markerPath(exe string) string { return exe + ".update" }

// failedPath is the note a rollback leaves for the next connection to Colony.
func failedPath(exe string) string { return exe + ".rolledback" }

type failed struct {
	Version string    `json:"version"`
	Error   string    `json:"error"`
	At      time.Time `json:"at"`
}

// Apply implements agent.Updater.
func (u *Updater) Apply(ctx context.Context, client *http.Client, server string, offer protocol.UpdateOffer) error {
	if !strings.HasPrefix(offer.URL, "/agent/download/") {
		return fmt.Errorf("refusing an update from %q: updates only come from Colony's /agent/download", offer.URL)
	}
	want := strings.ToLower(offer.SHA256)
	if len(want) != 64 {
		return errors.New("the update offer has no valid SHA-256")
	}
	// Refuse before downloading anything: not newer (a downgrade), unsigned, or this build
	// can't verify signatures at all.
	if cur := currentVersion(); !newer(offer.Version, cur) {
		return rejected("the offered build %s isn't newer than this agent (%s)", offer.Version, cur)
	}
	if err := checkSignable(trusted, offer); err != nil {
		return err
	}
	exe, err := executable(u.exe)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, server+offer.URL, nil)
	if err != nil {
		return err
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("download failed: %s", res.Status)
	}

	next := exe + ".new"
	f, err := os.OpenFile(next, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		return err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(res.Body, maxSize+1))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil && n > maxSize {
		err = errors.New("the download is too large")
	}
	if err == nil {
		got := hex.EncodeToString(h.Sum(nil))
		if got != want {
			err = fmt.Errorf("checksum mismatch (got %s, expected %s)", got, want)
		} else {
			// The signature covers what was actually downloaded.
			err = verifyWith(trusted, offer.Version, goos, goarch, got, offer.Signature)
		}
	}
	if err != nil {
		_ = os.Remove(next)
		return err
	}
	if err := os.Chmod(next, 0o755); err != nil {
		_ = os.Remove(next)
		return err
	}
	return swap(exe, next, marker{From: currentVersion(), To: offer.Version, At: time.Now().UTC()})
}

// swap moves exe to exe.old and next to exe, and writes the marker.
func swap(exe, next string, m marker) error {
	old := exe + ".old"
	_ = os.Remove(old)
	if err := os.Rename(exe, old); err != nil {
		_ = os.Remove(next)
		return fmt.Errorf("couldn't move the current binary aside: %w", err)
	}
	if err := os.Rename(next, exe); err != nil {
		_ = os.Rename(old, exe)
		return fmt.Errorf("couldn't put the new binary in place: %w", err)
	}
	// A note about an earlier rollback is out of date now.
	_ = os.Remove(failedPath(exe))
	b, _ := json.Marshal(m)
	if err := os.WriteFile(markerPath(exe), b, 0o600); err != nil {
		// Without a marker there's no automatic rollback; undo instead.
		_ = os.Rename(exe, next)
		_ = os.Rename(old, exe)
		_ = os.Remove(next)
		return err
	}
	return nil
}

// rollback puts exe.old back in place, removes the marker and leaves a note with the version
// that failed and why, for Colony.
func rollback(exe string, m marker, why string) error {
	old := exe + ".old"
	if _, err := os.Stat(old); err != nil {
		_ = os.Remove(markerPath(exe))
		return fmt.Errorf("no previous binary to roll back to: %w", err)
	}
	bad := exe + ".failed"
	_ = os.Remove(bad)
	if err := os.Rename(exe, bad); err != nil {
		return err
	}
	if err := os.Rename(old, exe); err != nil {
		_ = os.Rename(bad, exe)
		return err
	}
	// Best effort: without the note Colony just isn't told.
	b, _ := json.Marshal(failed{Version: m.To, Error: fmt.Sprintf("rolled back to %s: %s", m.From, why), At: time.Now().UTC()})
	_ = os.WriteFile(failedPath(exe), b, 0o600)
	return os.Remove(markerPath(exe))
}

// Failed returns the version of an update that was rolled back and why, until ClearFailed.
// The agent sends it in its hello.
func Failed() (version, reason string, ok bool) {
	exe, err := executable("")
	if err != nil {
		return "", "", false
	}
	return failedAt(exe)
}

func failedAt(exe string) (version, reason string, ok bool) {
	b, err := os.ReadFile(failedPath(exe))
	if err != nil {
		return "", "", false
	}
	var f failed
	if json.Unmarshal(b, &f) != nil || f.Version == "" {
		_ = os.Remove(failedPath(exe))
		return "", "", false
	}
	return f.Version, f.Error, true
}

// ClearFailed is called once Colony has answered a hello: it knows about the rollback now.
func ClearFailed() {
	if exe, err := executable(""); err == nil {
		_ = os.Remove(failedPath(exe))
	}
}

var (
	versionMu sync.Mutex
	version   = ""
	watch     struct {
		sync.Mutex
		timer *time.Timer
		exe   string
	}
)

// SetVersion records the running version for the marker.
func SetVersion(v string) { versionMu.Lock(); version = v; versionMu.Unlock() }

func currentVersion() string { versionMu.Lock(); defer versionMu.Unlock(); return version }

// Watch is called at startup. If an update is pending it counts the start; too many starts,
// or no Confirm within Grace, roll back and call restart.
func Watch(log *slog.Logger, restart func()) {
	exe, err := executable("")
	if err != nil {
		return
	}
	watchAt(log, exe, Grace, restart)
}

func watchAt(log *slog.Logger, exe string, grace time.Duration, restart func()) {
	b, err := os.ReadFile(markerPath(exe))
	if err != nil {
		return
	}
	var m marker
	if json.Unmarshal(b, &m) != nil {
		_ = os.Remove(markerPath(exe))
		return
	}
	m.Starts++
	if m.Starts > maxStarts {
		log.Error("the new version keeps failing to start; rolling back", "from", m.To, "to", m.From)
		if err := rollback(exe, m, "the new version kept failing to start"); err != nil {
			log.Error("rollback failed", "err", err)
			return
		}
		restart()
		return
	}
	b, _ = json.Marshal(m)
	_ = os.WriteFile(markerPath(exe), b, 0o600)
	log.Info("running a fresh update; waiting for Colony to confirm it", "version", m.To, "grace", grace)

	watch.Lock()
	defer watch.Unlock()
	watch.exe = exe
	watch.timer = time.AfterFunc(grace, func() {
		watch.Lock()
		pending := watch.timer != nil
		watch.timer = nil
		watch.Unlock()
		if !pending {
			return
		}
		log.Error("the new version didn't reconnect to Colony in time; rolling back", "from", m.To, "to", m.From)
		if err := rollback(exe, m, fmt.Sprintf("the new version didn't reconnect to Colony within %s", grace)); err != nil {
			log.Error("rollback failed", "err", err)
			return
		}
		restart()
	})
}

// Confirm is called once connected: the update worked, so drop the marker and old binary.
func Confirm(log *slog.Logger) {
	watch.Lock()
	defer watch.Unlock()
	if watch.timer == nil {
		return
	}
	watch.timer.Stop()
	watch.timer = nil
	_ = os.Remove(markerPath(watch.exe))
	_ = os.Remove(watch.exe + ".old")
	log.Info("update confirmed")
}
