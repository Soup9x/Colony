package collectors

import (
	"context"
	"os"
	"runtime"
	"time"
)

// Heartbeat reports that the agent is online, with OS, version and uptime.
type Heartbeat struct {
	AgentVersion string
	Started      time.Time
	// Container is true for the Docker build of the agent.
	Container bool
}

// HeartbeatData is one heartbeat reading.
type HeartbeatData struct {
	Hostname     string `json:"hostname"`
	OS           string `json:"os"`
	OSName       string `json:"osName,omitempty"`
	Arch         string `json:"arch"`
	AgentVersion string `json:"agentVersion"`
	UptimeSec    int64  `json:"uptimeSec,omitempty"`
	AgentUptime  int64  `json:"agentUptimeSec"`
	Container    bool   `json:"container"`
	CPUs         int    `json:"cpus"`
}

func (h *Heartbeat) Name() string { return "heartbeat" }
func (h *Heartbeat) Version() int { return 1 }

func (h *Heartbeat) Collect(_ context.Context) (any, error) {
	d := HeartbeatData{
		Hostname:     Hostname(),
		OS:           runtime.GOOS,
		OSName:       osName(),
		Arch:         runtime.GOARCH,
		AgentVersion: h.AgentVersion,
		AgentUptime:  int64(time.Since(h.Started).Seconds()),
		Container:    h.Container,
		CPUs:         runtime.NumCPU(),
	}
	if up, ok := hostUptime(); ok {
		d.UptimeSec = int64(up.Seconds())
	}
	return d, nil
}

// HostEnv names the host's name when the agent runs in a container (the container's own
// hostname is a random id).
const HostEnv = "COLONY_AGENT_HOSTNAME"

// Hostname is this host's name.
func Hostname() string {
	if h := os.Getenv(HostEnv); h != "" {
		return h
	}
	// In the Docker image the host's /etc/hostname may be mounted here.
	if b, err := os.ReadFile("/host/etc/hostname"); err == nil {
		if s := trimLine(string(b)); s != "" {
			return s
		}
	}
	h, _ := os.Hostname()
	return h
}

func trimLine(s string) string {
	for i, c := range s {
		if c == '\n' || c == '\r' {
			return s[:i]
		}
	}
	return s
}
