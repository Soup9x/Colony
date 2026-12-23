package collectors

import (
	"encoding/binary"
	"os"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	kernel32                 = windows.NewLazySystemDLL("kernel32.dll")
	procGetSystemTimes       = kernel32.NewProc("GetSystemTimes")
	procGlobalMemoryStatusEx = kernel32.NewProc("GlobalMemoryStatusEx")
	procEnumPageFiles        = kernel32.NewProc("K32EnumPageFilesW")
	procGetIfTable           = windows.NewLazySystemDLL("iphlpapi.dll").NewProc("GetIfTable")
)

func ft(f windows.Filetime) uint64 { return uint64(f.HighDateTime)<<32 | uint64(f.LowDateTime) }

// readCPU is GetSystemTimes: kernel time includes idle time.
func readCPU() cpuTimes {
	var idle, kernel, user windows.Filetime
	if procGetSystemTimes.Find() != nil {
		return cpuTimes{}
	}
	r, _, _ := procGetSystemTimes.Call(
		uintptr(unsafe.Pointer(&idle)),
		uintptr(unsafe.Pointer(&kernel)),
		uintptr(unsafe.Pointer(&user)),
	)
	if r == 0 {
		return cpuTimes{}
	}
	total := ft(kernel) + ft(user)
	i := min(ft(idle), total)
	return cpuTimes{busy: total - i, total: total, ok: true}
}

// memoryStatusEx is MEMORYSTATUSEX.
type memoryStatusEx struct {
	Length               uint32
	MemoryLoad           uint32
	TotalPhys            uint64
	AvailPhys            uint64
	TotalPageFile        uint64
	AvailPageFile        uint64
	TotalVirtual         uint64
	AvailVirtual         uint64
	AvailExtendedVirtual uint64
}

func readMem() (memInfo, bool) {
	if procGlobalMemoryStatusEx.Find() != nil {
		return memInfo{}, false
	}
	m := memoryStatusEx{}
	m.Length = uint32(unsafe.Sizeof(m))
	r, _, _ := procGlobalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&m)))
	if r == 0 || m.TotalPhys == 0 {
		return memInfo{}, false
	}
	// TotalPageFile and AvailPageFile are the commit limit and what's left of it, not page file
	// use: they count memory programs reserved but never touched.
	out := memInfo{total: m.TotalPhys, used: m.TotalPhys - min(m.AvailPhys, m.TotalPhys)}
	out.pageFile = readPageFiles()
	return out, true
}

// enumPageFileInformation is ENUM_PAGE_FILE_INFORMATION; the sizes are in pages.
type enumPageFileInformation struct {
	Size       uint32
	Reserved   uint32
	TotalSize  uintptr
	TotalInUse uintptr
	PeakUsage  uintptr
}

// pageFiles is what the callback adds to. Go never frees a Windows callback, so there is one,
// made on first use.
var pageFiles struct {
	sync.Mutex
	total, used uint64 // pages
}

var pageFileCallback = sync.OnceValue(func() uintptr {
	return windows.NewCallback(func(_ uintptr, info *enumPageFileInformation, _ *uint16) uintptr {
		pageFiles.total += uint64(info.TotalSize)
		pageFiles.used += uint64(info.TotalInUse)
		return 1 // go on to the next page file
	})
})

// readPageFiles adds up the page files (one per drive at most), or returns nil when Windows
// runs without one. The size is the current one: Windows can grow a page file it manages.
func readPageFiles() *SystemPageFile {
	if procEnumPageFiles.Find() != nil {
		return nil
	}
	pageFiles.Lock()
	defer pageFiles.Unlock()
	pageFiles.total, pageFiles.used = 0, 0
	r, _, _ := procEnumPageFiles.Call(pageFileCallback(), 0)
	if r == 0 || pageFiles.total == 0 {
		return nil
	}
	page := uint64(os.Getpagesize())
	return &SystemPageFile{
		Total: pageFiles.total * page,
		Used:  min(pageFiles.used, pageFiles.total) * page,
	}
}

// Windows has no load average.
func readLoad() *[3]float64 { return nil }

// readDisks lists the fixed drives (C:, D:, ...); removable, network and CD drives are left out.
func readDisks(_ bool) []SystemDisk {
	mask, err := windows.GetLogicalDrives()
	if err != nil {
		return nil
	}
	var out []SystemDisk
	for i := range 26 {
		if mask&(1<<uint(i)) == 0 {
			continue
		}
		root := string(rune('A'+i)) + `:\`
		p, err := windows.UTF16PtrFromString(root)
		if err != nil || windows.GetDriveType(p) != windows.DRIVE_FIXED {
			continue
		}
		var free, total, totalFree uint64
		if windows.GetDiskFreeSpaceEx(p, &free, &total, &totalFree) != nil || total == 0 {
			continue
		}
		out = append(out, SystemDisk{Mount: root[:2], Total: total, Used: total - min(totalFree, total)})
	}
	return out
}

// MIB_IFROW (GetIfTable): the fields read here and where they are.
const (
	ifRowSize        = 860
	ifRowType        = 516
	ifRowPhysAddrLen = 528
	ifRowPhysAddr    = 532
	ifRowInOctets    = 552
	ifRowOutOctets   = 576
	ifTypeLoopback   = 24
)

// The 32-bit counters wrap at 4 GiB; summed per adapter they would look like a reset, so
// each adapter's wraps are tracked here (one collector per process).
var ifWrap = map[string]*[4]uint64{} // MAC -> last rx, last tx, rx base, tx base

// readNet sums the bytes of the network adapters. GetIfTable also lists filter drivers
// stacked on an adapter with the same MAC and counters, so each MAC counts once.
func readNet() netCounters {
	if procGetIfTable.Find() != nil {
		return netCounters{}
	}
	size := uint32(0)
	procGetIfTable.Call(0, uintptr(unsafe.Pointer(&size)), 0)
	if size < 4 || size > 4<<20 {
		return netCounters{}
	}
	buf := make([]byte, size)
	r, _, _ := procGetIfTable.Call(uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)), 0)
	if r != 0 {
		return netCounters{}
	}
	return parseIfTable(buf)
}

func parseIfTable(buf []byte) netCounters {
	if len(buf) < 4 {
		return netCounters{}
	}
	le := binary.LittleEndian
	n := int(le.Uint32(buf))
	type pair struct{ rx, tx uint32 }
	byMAC := map[string]pair{}
	for i := range n {
		off := 4 + i*ifRowSize
		if off+ifRowSize > len(buf) {
			break
		}
		row := buf[off : off+ifRowSize]
		if le.Uint32(row[ifRowType:]) == ifTypeLoopback {
			continue
		}
		l := min(int(le.Uint32(row[ifRowPhysAddrLen:])), 8)
		if l == 0 {
			continue // tunnels and other software interfaces without a MAC
		}
		mac := string(row[ifRowPhysAddr : ifRowPhysAddr+l])
		p := pair{le.Uint32(row[ifRowInOctets:]), le.Uint32(row[ifRowOutOctets:])}
		if q, ok := byMAC[mac]; !ok || p.rx > q.rx {
			byMAC[mac] = p
		}
	}
	var out netCounters
	for mac, p := range byMAC {
		w := ifWrap[mac]
		if w == nil {
			w = &[4]uint64{}
			ifWrap[mac] = w
		}
		rx, tx := uint64(p.rx), uint64(p.tx)
		if rx < w[0] {
			w[2] += 1 << 32
		}
		if tx < w[1] {
			w[3] += 1 << 32
		}
		w[0], w[1] = rx, tx
		out.rx += w[2] + rx
		out.tx += w[3] + tx
		out.ok = true
	}
	return out
}
