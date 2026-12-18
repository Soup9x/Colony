//go:build !linux && !freebsd && !windows

package collectors

import (
	"runtime"
	"time"
)

func hostUptime() (time.Duration, bool) { return 0, false }

func osName() string { return runtime.GOOS }
