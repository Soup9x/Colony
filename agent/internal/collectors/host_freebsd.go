package collectors

import (
	"time"

	"golang.org/x/sys/unix"
)

// hostUptime is now minus kern.boottime.
func hostUptime() (time.Duration, bool) {
	tv, err := unix.SysctlTimeval("kern.boottime")
	if err != nil {
		return 0, false
	}
	return time.Since(time.Unix(tv.Unix())), true
}

func osName() string {
	t, _ := unix.Sysctl("kern.ostype")
	r, _ := unix.Sysctl("kern.osrelease")
	if t == "" {
		t = "FreeBSD"
	}
	if r == "" {
		return t
	}
	return t + " " + r
}
