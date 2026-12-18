package transport

import (
	"crypto/sha256"
	"crypto/x509"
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

// Behind a reverse proxy the agent still carries Colony's fingerprint, but sees the proxy's
// certificate: a chain the system trusts for that name is accepted, anything else isn't.
func TestPinOrTrustedCA(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("ok")) }))
	defer srv.Close()
	otherPin := "ab" + "cd"
	for len(otherPin) < 64 {
		otherPin += "00"
	}

	// Not trusted, not pinned: refused.
	if _, err := Client(otherPin, 5*time.Second).Get(srv.URL); !errors.Is(err, ErrFingerprint) {
		t.Fatalf("untrusted, unpinned certificate: got %v, want ErrFingerprint", err)
	}

	// Trusted by the system (here: a test pool), valid for 127.0.0.1: accepted despite the pin.
	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())
	roots = pool
	defer func() { roots = nil }()
	res, err := Client(otherPin, 5*time.Second).Get(srv.URL)
	if err != nil {
		t.Fatalf("CA-trusted certificate with another pin: %v", err)
	}
	res.Body.Close()

	// Trusted, but for a different name: refused.
	srv2 := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer srv2.Close()
	pool.AddCert(srv2.Certificate())
	c := Client(otherPin, 5*time.Second)
	c.Transport.(*http.Transport).TLSClientConfig.ServerName = "not-this-host.example"
	if _, err := c.Get(srv2.URL); !errors.Is(err, ErrFingerprint) {
		t.Fatalf("trusted certificate for the wrong name: got %v, want ErrFingerprint", err)
	}
}
