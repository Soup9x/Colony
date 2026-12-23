package collectors

import (
	"bytes"
	"context"
	"encoding/binary"
	"runtime"
	"strings"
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
	CPUPercent *float64        `json:"cpuPercent,omitempty"`
	CPUs       int             `json:"cpus"`
	Load       *[3]float64     `json:"load,omitempty"` // 1, 5 and 15 minutes (not on Windows)
	MemTotal   uint64          `json:"memTotal,omitempty"`
	MemUsed    uint64          `json:"memUsed,omitempty"`
	SwapTotal  uint64          `json:"swapTotal,omitempty"`
	SwapUsed   uint64          `json:"swapUsed,omitempty"`
	PageFile   *SystemPageFile `json:"pageFile,omitempty"` // Windows only, which has no swap
	Disks      []SystemDisk    `json:"disks"`
	NetRxBps   *float64        `json:"netRxBps,omitempty"`
	NetTxBps   *float64        `json:"netTxBps,omitempty"`
	UptimeSec  int64           `json:"uptimeSec,omitempty"`
}

// SystemPageFile is Windows' page files added up: their size now, and what's in them.
type SystemPageFile struct {
	Total uint64 `json:"total"`
	Used  uint64 `json:"used"`
}

// SystemDisk is one mounted filesystem (a drive letter on Windows).
type SystemDisk struct {
	Mount string `json:"mount"`
	Total uint64 `json:"total"`
	Used  uint64 `json:"used"`
}

// fsEntry is one mounted filesystem and its usage, before groupDisks.
type fsEntry struct {
	device, mount, fs string
	total, free       uint64
}

// groupDisks turns mounted filesystems into the disks to report, in order. A device mounted
// more than once (bind mounts, btrfs subvolumes) counts once. A ZFS pool is one disk named
// after the pool: every dataset reports the pool's free space plus its own data, so the
// pool's use is the datasets' data added up, and its size that plus the free space.
func groupDisks(entries []fsEntry) []SystemDisk {
	type pool struct {
		at         int
		used, free uint64
	}
	var out []SystemDisk
	seen := map[string]bool{}
	pools := map[string]*pool{}
	for _, e := range entries {
		if e.total == 0 || seen[e.device] {
			continue
		}
		seen[e.device] = true
		used := e.total - min(e.free, e.total)
		if e.fs != "zfs" {
			out = append(out, SystemDisk{Mount: e.mount, Total: e.total, Used: used})
			continue
		}
		name, _, _ := strings.Cut(e.device, "/")
		p := pools[name]
		if p == nil {
			p = &pool{at: len(out)}
			pools[name] = p
			out = append(out, SystemDisk{Mount: name})
		}
		p.used += used
		p.free = max(p.free, e.free) // the same for each dataset, unless one has a quota
	}
	for _, p := range pools {
		out[p.at].Used = p.used
		out[p.at].Total = p.used + p.free
	}
	return out
}

// virtualIf: whether an interface is loopback or one of the virtual ones (named by prefix) that
// containers, VMs, bridges and tunnels add; their traffic also passes a real interface.
func virtualIf(name string, prefixes []string) bool {
	if name == "lo" || strings.HasPrefix(name, "lo") && len(name) > 2 && name[2] >= '0' && name[2] <= '9' {
		return true
	}
	for _, p := range prefixes {
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}

// parseIfmibdata reads FreeBSD's struct ifmibdata: the name (16 bytes), five ints and four
// filler ints, then struct if_data at offset 56, whose own size (ifi_datalen, offset 6)
// must be the 152 bytes of FreeBSD 11 and later before its counters are trusted: received
// bytes at 64 and sent bytes at 72 within it. Little-endian, as on amd64 and arm64.
func parseIfmibdata(b []byte) (name string, rx, tx uint64, ok bool) {
	const at, size = 56, 152
	if len(b) < at+size {
		return "", 0, 0, false
	}
	if binary.LittleEndian.Uint16(b[at+6:]) != size {
		return "", 0, 0, false
	}
	nb := b[:16]
	if i := bytes.IndexByte(nb, 0); i >= 0 {
		nb = nb[:i]
	}
	if len(nb) == 0 {
		return "", 0, 0, false
	}
	return string(nb), binary.LittleEndian.Uint64(b[at+64:]), binary.LittleEndian.Uint64(b[at+72:]), true
}

// parseBSDLoadavg: three uint32 fixed-point values, then fscale as a C long (8 bytes after
// padding on 64-bit systems, 4 bytes right after on 32-bit ones).
func parseBSDLoadavg(b []byte) *[3]float64 {
	var scale uint64
	switch {
	case len(b) >= 24:
		scale = binary.LittleEndian.Uint64(b[16:])
	case len(b) >= 16:
		scale = uint64(binary.LittleEndian.Uint32(b[12:]))
	default:
		return nil
	}
	if scale == 0 {
		return nil
	}
	var l [3]float64
	for i := range 3 {
		l[i] = float64(binary.LittleEndian.Uint32(b[i*4:])) / float64(scale)
	}
	return &l
}

// bsdVirtualIf (FreeBSD): interfaces whose traffic also passes a real one: bridges, jails'
// epairs, VM taps, tunnels, VLANs and laggs (their member ports are counted), firewall logs.
var bsdVirtualIf = []string{"bridge", "epair", "tap", "tun", "vlan", "lagg", "wg", "pflog",
	"pfsync", "enc", "gif", "gre", "stf", "ipsec", "ovpn", "vm-", "vxlan"}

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
		out.PageFile = m.pageFile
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
	pageFile                         *SystemPageFile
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
