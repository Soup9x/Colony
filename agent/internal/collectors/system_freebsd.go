package collectors

import (
	"bytes"
	"encoding/binary"

	"golang.org/x/sys/unix"
)

// readCPU is kern.cp_time: user, nice, system, interrupt, idle (C longs).
func readCPU() cpuTimes {
	b, err := unix.SysctlRaw("kern.cp_time")
	if err != nil || len(b) < 5*8 {
		return cpuTimes{}
	}
	var total, idle uint64
	for i := range 5 {
		v := binary.LittleEndian.Uint64(b[i*8:])
		total += v
		if i == 4 {
			idle = v
		}
	}
	return cpuTimes{busy: total - idle, total: total, ok: true}
}

// readMem: free and inactive pages count as available.
func readMem() (memInfo, bool) {
	total, err := unix.SysctlUint64("hw.physmem")
	if err != nil || total == 0 {
		return memInfo{}, false
	}
	page, err1 := unix.SysctlUint32("hw.pagesize")
	free, err2 := unix.SysctlUint32("vm.stats.vm.v_free_count")
	inactive, err3 := unix.SysctlUint32("vm.stats.vm.v_inactive_count")
	if err1 != nil || err2 != nil || err3 != nil {
		return memInfo{total: total}, true
	}
	avail := (uint64(free) + uint64(inactive)) * uint64(page)
	return memInfo{total: total, used: total - min(avail, total)}, true
}

// readLoad is vm.loadavg: struct loadavg { fixpt_t ldavg[3]; long fscale; }.
func readLoad() *[3]float64 {
	b, err := unix.SysctlRaw("vm.loadavg")
	if err != nil {
		return nil
	}
	return parseBSDLoadavg(b)
}

// diskFSBSD are filesystems on real disks; devfs, tmpfs, nullfs, procfs and network shares
// are left out.
var diskFSBSD = map[string]bool{"ufs": true, "zfs": true, "ext2fs": true, "msdosfs": true}

func readDisks(_ bool) []SystemDisk {
	n, err := unix.Getfsstat(nil, unix.MNT_NOWAIT)
	if err != nil || n <= 0 {
		return nil
	}
	buf := make([]unix.Statfs_t, n)
	n, err = unix.Getfsstat(buf, unix.MNT_NOWAIT)
	if err != nil {
		return nil
	}
	var entries []fsEntry
	for _, st := range buf[:min(n, len(buf))] {
		fs := cString(st.Fstypename[:])
		if !diskFSBSD[fs] {
			continue
		}
		bs := st.Bsize
		entries = append(entries, fsEntry{
			device: cString(st.Mntfromname[:]),
			mount:  cString(st.Mntonname[:]),
			fs:     fs,
			total:  st.Blocks * bs,
			free:   uint64(max(st.Bfree, 0)) * bs,
		})
	}
	return groupDisks(entries)
}

func cString(b []byte) string {
	if i := bytes.IndexByte(b, 0); i >= 0 {
		b = b[:i]
	}
	return string(b)
}

// readNet sums each interface's byte counters from net.link.generic.ifdata.<n>.general
// (struct ifmibdata, the counters `netstat -i` shows).
func readNet() netCounters {
	count, err := unix.SysctlUint32("net.link.generic.system.ifcount")
	if err != nil {
		return netCounters{}
	}
	var n netCounters
	for i := 1; i <= int(min(count, 4096)); i++ {
		b, err := unix.SysctlRaw("net.link.generic.ifdata", i, 1) // IFDATA_GENERAL
		if err != nil {
			continue // an index with no interface (one was removed)
		}
		name, rx, tx, ok := parseIfmibdata(b)
		if !ok || virtualIf(name, bsdVirtualIf) {
			continue
		}
		n.rx += rx
		n.tx += tx
		n.ok = true
	}
	return n
}
