// Package protocol defines the JSON messages between the agent and Colony
// (ARCHITECTURE §8.2). Every message is an object with a "type".
package protocol

import "encoding/json"

// Version is the protocol this agent speaks. The core accepts a range of protocol versions
// and connects agents outside it in a limited "needs update" mode.
const Version = 1

// Envelope is used to read the type before decoding the rest.
type Envelope struct {
	Type string `json:"type"`
}

// CollectorInfo names a compiled-in collector and its version.
type CollectorInfo struct {
	Name    string `json:"name"`
	Version int    `json:"version"`
	// Actions this collector can run when the agent allows actions.
	Actions []string `json:"actions,omitempty"`
}

// OptInCollector is a collector the host has a say in (colony-agent settings), and whether
// the host turned it on.
type OptInCollector struct {
	Name string `json:"name"`
	On   bool   `json:"on"`
	// Version is set when the host leaves the collector to Colony, which may then turn it on.
	// It isn't in Hello.Collectors: a Colony from before this must not take it as turned on.
	Version int `json:"version,omitempty"`
	// Locked: the host refuses it, and the agent ignores a request to turn it on.
	Locked bool `json:"locked,omitempty"`
}

// Hello is the agent's first message after connecting.
type Hello struct {
	Type         string `json:"type"` // "hello"
	Protocol     int    `json:"protocol"`
	Version      string `json:"version"`
	OS           string `json:"os"`
	Arch         string `json:"arch"`
	Hostname     string `json:"hostname"`
	Platform     string `json:"platform"` // service manager, or "docker"
	Container    bool   `json:"container"`
	AllowActions bool   `json:"allowActions"`
	CanUpdate    bool   `json:"canUpdate"`
	// SelfUpdate is this host's setting (off: Colony never gets this agent to update itself).
	SelfUpdate bool `json:"selfUpdate"`
	// DomainController: self-update and actions default to off on domain controllers.
	DomainController bool            `json:"domainController"`
	Collectors       []CollectorInfo `json:"collectors"`
	// OptIn lists the collectors this build has that the host has a say in: turned on there,
	// left to Colony, or refused.
	OptIn []OptInCollector `json:"optIn,omitempty"`
	// FailedUpdate is set after a self-update was rolled back, until Colony has answered a
	// hello carrying it. Colony then doesn't offer that version again right away.
	FailedUpdate *FailedUpdate `json:"failedUpdate,omitempty"`
}

// FailedUpdate names a build this agent installed and then rolled back.
type FailedUpdate struct {
	Version string `json:"version"`
	Error   string `json:"error,omitempty"`
}

// CollectorConfig turns one collector on.
type CollectorConfig struct {
	IntervalSec int `json:"intervalSec"`
	// Targets are the things added in Colony that this agent reads, for a collector that
	// takes them (ups).
	Targets json.RawMessage `json:"targets,omitempty"`
}

// Config is sent by the core after hello and whenever the set of collectors that installed
// modules need changes. Collectors not listed are off.
type Config struct {
	Type       string                     `json:"type"` // "config"
	AgentID    string                     `json:"agentId"`
	Compatible bool                       `json:"compatible"`
	Collectors map[string]CollectorConfig `json:"collectors"`
}

// Sample carries one collector reading.
type Sample struct {
	Type      string `json:"type"` // "sample"
	Collector string `json:"collector"`
	At        string `json:"at"` // RFC 3339
	Data      any    `json:"data,omitempty"`
	Error     string `json:"error,omitempty"`
}

// ActionRequest asks a collector to run an action (only after the core checked the module's
// permission and the user confirmed).
type ActionRequest struct {
	Type      string          `json:"type"` // "action.request"
	ID        string          `json:"id"`
	Collector string          `json:"collector"`
	Action    string          `json:"action"`
	Params    json.RawMessage `json:"params,omitempty"`
}

// ActionResult answers an ActionRequest.
type ActionResult struct {
	Type  string `json:"type"` // "action.result"
	ID    string `json:"id"`
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
	Data  any    `json:"data,omitempty"`
}

// UpdateOffer tells the agent a newer build is available from Colony.
type UpdateOffer struct {
	Type    string `json:"type"` // "update.offer"
	Version string `json:"version"`
	URL     string `json:"url"` // path on the Colony server, e.g. /agent/download/linux/amd64
	SHA256  string `json:"sha256"`
	// Signature is the release signature of the build (base64 Ed25519, see
	// internal/update/signature.go). The agent refuses builds without a valid one.
	Signature string `json:"signature,omitempty"`
}

// UpdateStatus reports progress of a self-update.
type UpdateStatus struct {
	Type    string `json:"type"`  // "update.status"
	State   string `json:"state"` // downloading | installed | failed | skipped | rejected
	Version string `json:"version"`
	Error   string `json:"error,omitempty"`
}
