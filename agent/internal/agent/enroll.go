package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"runtime"
	"time"

	"github.com/soup9x/colony/agent/internal/collectors"
	"github.com/soup9x/colony/agent/internal/config"
	"github.com/soup9x/colony/agent/internal/transport"
)

// EnrollRequest is what the agent sends with its one-time token.
type EnrollRequest struct {
	Token        string `json:"token"`
	Hostname     string `json:"hostname"`
	OS           string `json:"os"`
	Arch         string `json:"arch"`
	Version      string `json:"version"`
	AllowActions bool   `json:"allowActions"`
	Container    bool   `json:"container"`
	// AgentID and Credential are what this host already has for the same Colony, if
	// anything. With them Colony keeps the existing agent instead of adding a second one.
	AgentID    string `json:"agentId,omitempty"`
	Credential string `json:"credential,omitempty"`
}

type enrollResponse struct {
	AgentID    string `json:"agentId"`
	Credential string `json:"credential"`
	Error      string `json:"error"`
	Message    string `json:"message"`
}

// ErrTokenRejected means Colony refused the enrollment code: used, expired or unknown.
var ErrTokenRejected = errors.New("the enrollment code was refused")

// Enroll trades a one-time token for the agent's long-lived credential and returns the
// config to save. prev is the enrollment saved on this host, if any: when it is for the same
// Colony its credential is sent along, so installing again doesn't create a duplicate agent.
func Enroll(ctx context.Context, server, fingerprint, token, version string, allowActions, container bool, prev *config.Config) (*config.Config, error) {
	server, err := config.NormalizeServer(server)
	if err != nil {
		return nil, err
	}
	if fingerprint != "" {
		if fingerprint, err = config.NormalizeFingerprint(fingerprint); err != nil {
			return nil, err
		}
	}
	enroll := EnrollRequest{
		Token:        token,
		Hostname:     collectors.Hostname(),
		OS:           runtime.GOOS,
		Arch:         runtime.GOARCH,
		Version:      version,
		AllowActions: allowActions,
		Container:    container,
	}
	// The saved credential only ever goes to the Colony it came from.
	if prev != nil && prev.Server == server {
		enroll.AgentID, enroll.Credential = prev.AgentID, prev.Credential
	}
	body, _ := json.Marshal(enroll)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, server+"/agent/enroll", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := transport.Client(fingerprint, 30*time.Second).Do(req)
	if err != nil {
		return nil, fmt.Errorf("couldn't reach Colony at %s: %w", server, err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	var out enrollResponse
	if err := json.Unmarshal(raw, &out); err != nil && !transport.FromColony(res) {
		return nil, transport.NotColony(res)
	}
	if res.StatusCode != http.StatusOK {
		msg := out.Message
		if msg == "" {
			msg = res.Status
		}
		if out.Error == "agent_invalid_token" {
			return nil, fmt.Errorf("%w: %s", ErrTokenRejected, msg)
		}
		return nil, fmt.Errorf("Colony refused the enrollment: %s", msg)
	}
	if out.AgentID == "" || out.Credential == "" {
		return nil, fmt.Errorf("Colony sent an incomplete enrollment answer")
	}
	return &config.Config{
		Server:       server,
		Fingerprint:  fingerprint,
		AgentID:      out.AgentID,
		Credential:   out.Credential,
		AllowActions: allowActions,
	}, nil
}
