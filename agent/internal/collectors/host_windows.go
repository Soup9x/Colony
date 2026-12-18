package collectors

import (
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var getTickCount64 = windows.NewLazySystemDLL("kernel32.dll").NewProc("GetTickCount64")

// hostUptime is GetTickCount64: milliseconds since boot.
func hostUptime() (time.Duration, bool) {
	if getTickCount64.Find() != nil {
		return 0, false
	}
	ms, _, _ := getTickCount64.Call()
	return time.Duration(ms) * time.Millisecond, true
}

// osName is the product name and release from the registry, e.g. "Windows 11 Pro 24H2".
func osName() string {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\Microsoft\Windows NT\CurrentVersion`, registry.QUERY_VALUE)
	if err != nil {
		return "Windows"
	}
	defer k.Close()
	name, _, err := k.GetStringValue("ProductName")
	if err != nil || name == "" {
		return "Windows"
	}
	if v, _, err := k.GetStringValue("DisplayVersion"); err == nil && v != "" {
		name += " " + v
	}
	return name
}
