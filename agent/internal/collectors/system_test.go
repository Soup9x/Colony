package collectors

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

// On the machine running the tests (CI runs them on Linux and Windows): the second reading
// has a CPU percentage, and memory and at least one disk are there.
func TestSystemCollectsThisHost(t *testing.T) {
	s := &System{}
	if _, err := s.Collect(context.Background()); err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond)
	v, err := s.Collect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	got := v.(SystemSample)
	b, _ := json.Marshal(got)
	t.Logf("%s", b)
	if !supportedOS {
		return
	}
	if got.CPUPercent == nil || *got.CPUPercent < 0 || *got.CPUPercent > 100 {
		t.Errorf("cpuPercent = %v", got.CPUPercent)
	}
	if got.MemTotal == 0 || got.MemUsed == 0 || got.MemUsed > got.MemTotal {
		t.Errorf("memory = %d of %d", got.MemUsed, got.MemTotal)
	}
	if len(got.Disks) == 0 || got.Disks[0].Total == 0 || got.Disks[0].Used > got.Disks[0].Total {
		t.Errorf("disks = %+v", got.Disks)
	}
	if got.UptimeSec <= 0 {
		t.Errorf("uptime = %d", got.UptimeSec)
	}
}

func TestCounterDelta(t *testing.T) {
	if counterDelta(10, 25) != 15 || counterDelta(25, 10) != 0 {
		t.Fatal("counterDelta")
	}
}
