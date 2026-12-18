package transport

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestPinnedFingerprint(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("ok")) }))
	defer srv.Close()
	sum := sha256.Sum256(srv.Certificate().Raw)
	good := hex.EncodeToString(sum[:])

	res, err := Client(good, 5*time.Second).Get(srv.URL)
	if err != nil {
		t.Fatalf("pinned client failed: %v", err)
	}
	res.Body.Close()

	bad := "00" + good[2:]
	if _, err := Client(bad, 5*time.Second).Get(srv.URL); !errors.Is(err, ErrFingerprint) {
		t.Fatalf("wrong pin: got %v, want ErrFingerprint", err)
	}
	// No pin: normal CA verification rejects the self-signed test certificate.
	if _, err := Client("", 5*time.Second).Get(srv.URL); err == nil {
		t.Fatal("unpinned client accepted a self-signed certificate")
	}
}
