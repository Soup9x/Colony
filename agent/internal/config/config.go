// Package config holds the agent's on-disk configuration: where Colony is, how to trust it,
// and the agent's own long-lived credential. The file is written with mode 0600.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// Config is the agent's saved state after enrollment.
type Config struct {
	// Server is Colony's base URL, for example https://192.168.1.5:8080 or
	// https://colony.example.com. Always https: on a plain-HTTP install the core answers TLS
	// on the same port with its own certificate.
	Server string `json:"server"`
	// Fingerprint is the SHA-256 of Colony's self-signed certificate (hex). When set, the agent
	// trusts exactly that certificate; when empty, normal CA verification applies.
	Fingerprint string `json:"fingerprint,omitempty"`
	AgentID     string `json:"agentId"`
	Credential  string `json:"credential"`
	// AllowActions is chosen at install time. Without it every action request is refused.
	AllowActions bool `json:"allowActions"`
}

// EnvPath overrides the config file location (used by the Docker image).
const EnvPath = "COLONY_AGENT_CONFIG"

// DefaultPath is where the agent keeps its config on this OS.
func DefaultPath() string {
	if p := os.Getenv(EnvPath); p != "" {
		return p
	}
	switch runtime.GOOS {
	case "windows":
		base := os.Getenv("ProgramData")
		if base == "" {
			base = `C:\ProgramData`
		}
		return filepath.Join(base, "Colony Agent", "agent.json")
	case "freebsd":
		return "/usr/local/etc/colony-agent/agent.json"
	default:
		return "/etc/colony-agent/agent.json"
	}
}

// ErrNotEnrolled is returned by Load when there is no config file yet.
var ErrNotEnrolled = errors.New("this agent isn't enrolled yet")

// Load reads and checks the config file.
func Load(path string) (*Config, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotEnrolled
	}
	if err != nil {
		return nil, err
	}
	var c Config
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if err := c.Validate(); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return &c, nil
}

// Validate checks the fields an enrolled agent needs.
func (c *Config) Validate() error {
	if _, err := NormalizeServer(c.Server); err != nil {
		return err
	}
	if c.AgentID == "" || c.Credential == "" {
		return errors.New("missing agent id or credential; enroll again")
	}
	if c.Fingerprint != "" {
		if _, err := NormalizeFingerprint(c.Fingerprint); err != nil {
			return err
		}
	}
	return nil
}

// Save writes the config atomically with owner-only permissions.
func (c *Config) Save(path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o600); err != nil {
		return err
	}
	// WriteFile keeps the mode of an existing file; make sure it's 0600.
	if err := os.Chmod(tmp, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// NormalizeServer accepts a base URL (https, or http/ws/wss for convenience) and returns
// the https form without a trailing slash or path.
func NormalizeServer(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", errors.New("no server address")
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return "", fmt.Errorf("invalid server address %q", raw)
	}
	switch u.Scheme {
	case "https", "wss", "http", "ws":
		// Colony answers TLS on its HTTP port, so the agent always uses TLS.
		u.Scheme = "https"
	default:
		return "", fmt.Errorf("invalid server address %q: use https://host:port", raw)
	}
	u.Path, u.RawQuery, u.Fragment, u.User = "", "", "", nil
	return u.String(), nil
}

// NormalizeFingerprint accepts "sha256:AB:CD…", "abcd…" and similar, and returns 64
// lowercase hex characters.
func NormalizeFingerprint(raw string) (string, error) {
	f := strings.ToLower(strings.TrimSpace(raw))
	f = strings.TrimPrefix(f, "sha256:")
	f = strings.NewReplacer(":", "", " ", "", "-", "").Replace(f)
	if len(f) != 64 || strings.Trim(f, "0123456789abcdef") != "" {
		return "", fmt.Errorf("invalid certificate fingerprint %q", raw)
	}
	return f, nil
}
