// Package transport builds the HTTP client the agent uses to reach Colony: either normal CA
// verification (Colony behind a reverse proxy with a real certificate) or an exact pin on
// the SHA-256 of Colony's self-signed certificate.
package transport

import (
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/http"
	"time"
)

// ErrFingerprint means Colony presented a certificate other than the pinned one.
var ErrFingerprint = errors.New("Colony's certificate doesn't match the pinned fingerprint")

// TLSConfig returns the TLS settings for a pinned fingerprint (normalized hex) or, when it is
// empty, the system's CA verification.
func TLSConfig(fingerprint string) *tls.Config {
	cfg := &tls.Config{MinVersion: tls.VersionTLS12}
	if fingerprint == "" {
		return cfg
	}
	// Pinned: skip CA and hostname checks (the certificate is self-signed and the agent may
	// reach Colony by IP) and require the exact certificate instead.
	cfg.InsecureSkipVerify = true
	cfg.VerifyConnection = func(cs tls.ConnectionState) error {
		if len(cs.PeerCertificates) == 0 {
			return ErrFingerprint
		}
		sum := sha256.Sum256(cs.PeerCertificates[0].Raw)
		if got := hex.EncodeToString(sum[:]); got != fingerprint {
			return fmt.Errorf("%w (got sha256:%s)", ErrFingerprint, got)
		}
		return nil
	}
	return cfg
}

// Client returns an HTTP client for Colony. Timeout 0 means none (the WebSocket dial
// applies its own deadline).
func Client(fingerprint string, timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			Proxy:               http.ProxyFromEnvironment,
			DialContext:         (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
			TLSClientConfig:     TLSConfig(fingerprint),
			TLSHandshakeTimeout: 10 * time.Second,
			ForceAttemptHTTP2:   false,
			MaxIdleConns:        2,
			IdleConnTimeout:     60 * time.Second,
		},
	}
}
