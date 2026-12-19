package collectors

import (
	"context"
	"runtime"
	"sync"
	"time"
)

// System reports how busy the host is: CPU, memory, disks, network and load, like a small
// Beszel. Read-only, from the OS's own counters (/proc on Linux, Win32 on Windows, sysctl
// on FreeBSD); no commands are run. CPU and network are rates, so the first reading after
// a start has none.
type System struct {
	// Container: the agent runs in Docker. Only the root filesystem is reported then (the
	// container's other mounts are files and volumes, not the host's disks).
	Container bool

	mu      sync.Mutex
	prevCPU cpuTimes
	prevNet netCounters
	prevAt  time.Time
}

// SystemSample is one reading. Sizes are bytes; rates are bytes per second.
type SystemSample struct {
	CPUPercent *float64     `json:"cpuPercent,omitempty"`
	CPUs       int          `json:"cpus"`
	Load       *[3]float64  `json:"load,omitempty"` // 1, 5 and 15 minutes (not on Windows)
	MemTotal   uint64       `json:"memTotal,omitempty"`
	MemUsed    uint64       `json:"memUsed,omitempty"`
	SwapTotal  uint64       `json:"swapTotal,omitempty"`
	SwapUsed   uint64       `json:"swapUsed,omitempty"`
	Disks      []SystemDisk `json:"disks"`
	NetRxBps   *float64     `json:"netRxBps,omitempty"`
	NetTxBps   *float64     `json:"netTxBps,omitempty"`
	UptimeSec  int64        `json:"uptimeSec,omitempty"`
}

// SystemDisk is one mounted filesystem (a drive letter on Windows).
type SystemDisk struct {
	Mount string `json:"mount"`
	Total uint64 `json:"total"`
	Used  uint64 `json:"used"`
}

// maxDisks keeps a host with many mounts from sending a huge reading.
const maxDisks = 16

type cpuTimes struct {
	busy, total uint64
	ok          bool
}

type netCounters struct {
	rx, tx uint64
	ok     bool
}

func (s *System) Name() string { return "system" }
func (s *System) Version() int { return 1 }

func (s *System) Collect(_ context.Context) (any, error) {
	now := time.Now()
	out := SystemSample{CPUs: runtime.NumCPU(), Disks: []SystemDisk{}}

	s.mu.Lock()
	cpu := readCPU()
	net := readNet()
	if cpu.ok && s.prevCPU.ok && cpu.total > s.prevCPU.total && cpu.busy >= s.prevCPU.busy {
		p := float64(cpu.busy-s.prevCPU.busy) / float64(cpu.total-s.prevCPU.total) * 100
		p = clampPercent(p)
		out.CPUPercent = &p
	}
	if net.ok && s.prevNet.ok && !s.prevAt.IsZero() {
		if sec := now.Sub(s.prevAt).Seconds(); sec > 0 {
			rx := float64(counterDelta(s.prevNet.rx, net.rx)) / sec
			tx := float64(counterDelta(s.prevNet.tx, net.tx)) / sec
			out.NetRxBps, out.NetTxBps = &rx, &tx
		}
	}
	s.prevCPU, s.prevNet, s.prevAt = cpu, net, now
	s.mu.Unlock()

	if m, ok := readMem(); ok {
		out.MemTotal, out.MemUsed, out.SwapTotal, out.SwapUsed = m.total, m.used, m.swapTotal, m.swapUsed
	}
	out.Load = readLoad()
	disks := readDisks(s.Container)
	if len(disks) > maxDisks {
		disks = disks[:maxDisks]
	}
	out.Disks = append(out.Disks, disks...)
	if up, ok := hostUptime(); ok {
		out.UptimeSec = int64(up.Seconds())
	}
	return out, nil
}

type memInfo struct {
	total, used, swapTotal, swapUsed uint64
}

// counterDelta is b-a for counters that only grow, or 0 when one was reset (a reboot, an
// interface gone); 32-bit counters (Windows) are taken care of by the caller.
func counterDelta(a, b uint64) uint64 {
	if b < a {
		return 0
	}
	return b - a
}

func clampPercent(p float64) float64 {
	if p < 0 {
		return 0
	}
	if p > 100 {
		return 100
	}
	return p
}
