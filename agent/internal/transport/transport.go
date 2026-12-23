// Package transport builds the HTTP client the agent uses to reach Colony. With a fingerprint
// it accepts exactly one of two things: Colony's own self-signed certificate (the pin), or a
// certificate that verifies normally against the system's CAs for the server's name (Colony
// behind a reverse proxy with a real certificate). Without a fingerprint, only the latter.
// There is no option that skips verification.
//
// It also recognizes answers that come from something in front of Colony (a sign-in page such as
// Cloudflare Access, a bot check) instead of from Colony.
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
	"strings"
	"time"
)

// ErrFingerprint means Colony presented a certificate that is neither the pinned one nor
// valid for the server's name.
var ErrFingerprint = errors.New("Colony's certificate doesn't match the pinned fingerprint and isn't trusted by this system")

// ErrNotColony means something in front of Colony answered instead of Colony.
var ErrNotColony = errors.New("something in front of Colony answered instead of Colony. " +
	"If this address needs a sign-in (such as Cloudflare Access), let /agent/ through without one; " +
	"if it goes through Cloudflare, its bot protection may be blocking the agent")

// UserAgent is sent with every request: Cloudflare's Browser Integrity Check, for one, blocks
// clients that don't say what they are. main adds the version.
var UserAgent = "colony-agent"

// FromColony tells whether a response can be Colony's own. Colony answers the agent's requests
// with JSON (or no body); a sign-in or block page is HTML or plain text.
func FromColony(res *http.Response) bool {
	ct := res.Header.Get("Content-Type")
	return res.Header.Get("Cf-Mitigated") == "" && (ct == "" || strings.HasPrefix(ct, "application/json"))
}

// NotColony describes a response that isn't Colony's.
func NotColony(res *http.Response) error {
	return fmt.Errorf("%w (HTTP %d from %s)", ErrNotColony, res.StatusCode, res.Request.URL.Host)
}

// checkRedirect follows redirects on Colony's own host only. Elsewhere is a sign-in page, and
// nothing of the agent's should be sent there.
func checkRedirect(req *http.Request, via []*http.Request) error {
	if req.URL.Host != via[0].URL.Host || req.URL.Scheme != "https" {
		return fmt.Errorf("%w (redirected to %s)", ErrNotColony, req.URL.Host)
	}
	if len(via) >= 10 {
		return errors.New("stopped after 10 redirects")
	}
	return nil
}

// namedTransport adds the User-Agent.
type namedTransport struct{ *http.Transport }

func (t namedTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	req = req.Clone(req.Context())
	req.Header.Set("User-Agent", UserAgent)
	return t.Transport.RoundTrip(req)
}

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
		Timeout:       timeout,
		CheckRedirect: checkRedirect,
		Transport: namedTransport{&http.Transport{
			Proxy:               http.ProxyFromEnvironment,
			DialContext:         (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
			TLSClientConfig:     TLSConfig(fingerprint),
			TLSHandshakeTimeout: 10 * time.Second,
			ForceAttemptHTTP2:   false,
			MaxIdleConns:        2,
			IdleConnTimeout:     60 * time.Second,
		}},
	}
}
