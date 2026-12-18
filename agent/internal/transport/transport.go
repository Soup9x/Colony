// Package transport builds the HTTP client the agent uses to reach Colony. With a fingerprint
// it accepts exactly one of two things: Colony's own self-signed certificate (the pin), or a
// certificate that verifies normally against the system's CAs for the server's name (Colony
// behind a reverse proxy with a real certificate). Without a fingerprint, only the latter.
// There is no option that skips verification.
package transport

import (
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/http"
	"time"
)

// ErrFingerprint means Colony presented a certificate that is neither the pinned one nor
// valid for the server's name.
var ErrFingerprint = errors.New("Colony's certificate doesn't match the pinned fingerprint and isn't trusted by this system")

// roots is the CA pool for normal verification; nil means the system's. Tests replace it.
var roots *x509.CertPool

// TLSConfig returns the TLS settings for a pinned fingerprint (normalized hex) or, when it is
// empty, the system's CA verification.
func TLSConfig(fingerprint string) *tls.Config {
	cfg := &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots}
	if fingerprint == "" {
		return cfg
	}
	// The pin replaces CA and hostname checks for Colony's self-signed certificate (the agent
	// may reach it by IP), so Go's default check is off and VerifyConnection does both:
	// exact pin, or a chain that verifies for the name the agent dialed.
	cfg.InsecureSkipVerify = true
	cfg.VerifyConnection = func(cs tls.ConnectionState) error {
		if len(cs.PeerCertificates) == 0 {
			return ErrFingerprint
		}
		sum := sha256.Sum256(cs.PeerCertificates[0].Raw)
		got := hex.EncodeToString(sum[:])
		if got == fingerprint {
			return nil
		}
		inter := x509.NewCertPool()
		for _, c := range cs.PeerCertificates[1:] {
			inter.AddCert(c)
		}
		_, err := cs.PeerCertificates[0].Verify(x509.VerifyOptions{
			DNSName:       cs.ServerName,
			Roots:         roots,
			Intermediates: inter,
		})
		if err == nil {
			return nil
		}
		return fmt.Errorf("%w (got sha256:%s; %v)", ErrFingerprint, got, err)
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
