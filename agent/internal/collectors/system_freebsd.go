package collectors

import (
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

func readLoad() *[3]float64 { return nil }

func readDisks(_ bool) []SystemDisk {
	var st unix.Statfs_t
	if unix.Statfs("/", &st) != nil {
		return nil
	}
	bs := uint64(st.Bsize)
	total := st.Blocks * bs
	free := uint64(max(st.Bfree, 0)) * bs
	return []SystemDisk{{Mount: "/", Total: total, Used: total - min(free, total)}}
}

func readNet() netCounters { return netCounters{} }
