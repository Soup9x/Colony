package collectors

import (
	"context"
	"runtime"
	"testing"
	"time"
)

func TestHeartbeat(t *testing.T) {
	t.Setenv(HostEnv, "node-1")
	h := &Heartbeat{AgentVersion: "1.0.0", Started: time.Now().Add(-90 * time.Second)}
	v, err := h.Collect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	d := v.(HeartbeatData)
	if d.Hostname != "node-1" || d.OS != runtime.GOOS || d.AgentVersion != "1.0.0" || d.AgentUptime < 89 || d.OSName == "" {
		t.Fatalf("unexpected heartbeat %+v", d)
	}
	if runtime.GOOS == "linux" && d.UptimeSec <= 0 {
		t.Fatalf("no host uptime on linux: %+v", d)
	}
}
