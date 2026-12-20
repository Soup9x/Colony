package collectors

import (
	"bufio"
	"io"
	"os"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

// readCPU sums the first "cpu" line of /proc/stat: busy is everything but idle and iowait.
func readCPU() cpuTimes {
	f, err := os.Open("/proc/stat")
	if err != nil {
		return cpuTimes{}
	}
	defer f.Close()
	return parseProcStat(f)
}

func parseProcStat(r io.Reader) cpuTimes {
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) < 5 || f[0] != "cpu" {
			continue
		}
		var total, idle uint64
		// user nice system idle iowait irq softirq steal (guest time is already in user).
		for i, v := range f[1:] {
			if i >= 8 {
				break
			}
			n, err := strconv.ParseUint(v, 10, 64)
			if err != nil {
				return cpuTimes{}
			}
			total += n
			if i == 3 || i == 4 {
				idle += n
			}
		}
		return cpuTimes{busy: total - idle, total: total, ok: true}
	}
	return cpuTimes{}
}

// readMem is /proc/meminfo: used is total minus available (what the kernel could free).
func readMem() (memInfo, bool) {
	f, err := os.Open("/proc/meminfo")
	if err != nil {
		return memInfo{}, false
	}
	defer f.Close()
	return parseMeminfo(f)
}

func parseMeminfo(r io.Reader) (memInfo, bool) {
	v := map[string]uint64{}
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		k, rest, ok := strings.Cut(sc.Text(), ":")
		if !ok {
			continue
		}
		f := strings.Fields(rest)
		if len(f) == 0 {
			continue
		}
		n, err := strconv.ParseUint(f[0], 10, 64)
		if err != nil {
			continue
		}
		v[k] = n * 1024 // kB
	}
	total, ok := v["MemTotal"]
	if !ok || total == 0 {
		return memInfo{}, false
	}
	avail, ok := v["MemAvailable"]
	if !ok { // kernels before 3.14
		avail = v["MemFree"] + v["Buffers"] + v["Cached"]
	}
	m := memInfo{total: total, used: total - min(avail, total)}
	m.swapTotal = v["SwapTotal"]
	m.swapUsed = m.swapTotal - min(v["SwapFree"], m.swapTotal)
	return m, true
}

func readLoad() *[3]float64 {
	b, err := os.ReadFile("/proc/loadavg")
	if err != nil {
		return nil
	}
	return parseLoadavg(string(b))
}

func parseLoadavg(s string) *[3]float64 {
	f := strings.Fields(s)
	if len(f) < 3 {
		return nil
	}
	var l [3]float64
	for i := range 3 {
		n, err := strconv.ParseFloat(f[i], 64)
		if err != nil {
			return nil
		}
		l[i] = n
	}
	return &l
}

// diskFS are filesystems on real disks; everything else in /proc/mounts (proc, tmpfs,
// cgroup, overlay, squashfs snaps, network shares) is left out.
var diskFS = map[string]bool{
	"ext2": true, "ext3": true, "ext4": true, "xfs": true, "btrfs": true, "zfs": true,
	"vfat": true, "exfat": true, "ntfs": true, "ntfs3": true, "f2fs": true, "jfs": true,
	"reiserfs": true, "bcachefs": true,
}

func readDisks(container bool) []SystemDisk {
	if container {
		if d, ok := statDisk("/"); ok {
			return []SystemDisk{d}
		}
		return nil
	}
	f, err := os.Open("/proc/self/mounts")
	if err != nil {
		return nil
	}
	defer f.Close()
	var out []SystemDisk
	seen := map[string]bool{} // a device mounted twice (btrfs subvolumes, bind mounts) once
	for _, m := range parseMounts(f) {
		if seen[m.device] {
			continue
		}
		if d, ok := statDisk(m.mount); ok && d.Total > 0 {
			seen[m.device] = true
			out = append(out, d)
		}
	}
	return out
}

type mountEntry struct{ device, mount, fs string }

func parseMounts(r io.Reader) []mountEntry {
	var out []mountEntry
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) < 3 || !diskFS[f[2]] {
			continue
		}
		// Mount points escape spaces as \040.
		mount := strings.ReplaceAll(f[1], `\040`, " ")
		if strings.HasPrefix(mount, "/snap/") || strings.HasPrefix(mount, "/var/lib/docker/") {
			continue
		}
		out = append(out, mountEntry{device: f[0], mount: mount, fs: f[2]})
	}
	return out
}

func statDisk(path string) (SystemDisk, bool) {
	var st unix.Statfs_t
	if err := unix.Statfs(path, &st); err != nil {
		return SystemDisk{}, false
	}
	bs := uint64(st.Bsize)
	total := st.Blocks * bs
	free := st.Bfree * bs
	return SystemDisk{Mount: path, Total: total, Used: total - min(free, total)}, true
}

// readNet sums received and sent bytes over the host's interfaces, leaving out loopback and
// the virtual ones Docker and VMs add (their traffic also passes a real interface).
func readNet() netCounters {
	f, err := os.Open("/proc/net/dev")
	if err != nil {
		return netCounters{}
	}
	defer f.Close()
	return parseNetDev(f)
}

var virtualIf = []string{"lo", "veth", "docker", "br-", "virbr", "vnet", "cni", "flannel", "cali", "tap", "ifb"}

func parseNetDev(r io.Reader) netCounters {
	var n netCounters
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		name, rest, ok := strings.Cut(sc.Text(), ":")
		if !ok {
			continue // the two header lines
		}
		name = strings.TrimSpace(name)
		skip := false
		for _, p := range virtualIf {
			if name == p || (p != "lo" && strings.HasPrefix(name, p)) {
				skip = true
				break
			}
		}
		f := strings.Fields(rest)
		if skip || len(f) < 9 {
			continue
		}
		rx, err1 := strconv.ParseUint(f[0], 10, 64)
		tx, err2 := strconv.ParseUint(f[8], 10, 64)
		if err1 != nil || err2 != nil {
			continue
		}
		n.rx += rx
		n.tx += tx
		n.ok = true
	}
	return n
}
