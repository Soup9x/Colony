package collectors

import (
	"bufio"
	"os"
	"strconv"
	"strings"
	"time"
)

// hostUptime reads /proc/uptime (the host's, also inside a container).
func hostUptime() (time.Duration, bool) {
	b, err := os.ReadFile("/proc/uptime")
	if err != nil {
		return 0, false
	}
	f := strings.Fields(string(b))
	if len(f) == 0 {
		return 0, false
	}
	s, err := strconv.ParseFloat(f[0], 64)
	if err != nil {
		return 0, false
	}
	return time.Duration(s * float64(time.Second)), true
}

// osName is PRETTY_NAME from os-release; in the Docker image the host's file is mounted at
// /host/etc/os-release.
func osName() string {
	for _, p := range []string{"/host/etc/os-release", "/etc/os-release", "/usr/lib/os-release"} {
		if n := prettyName(p); n != "" {
			return n
		}
	}
	return "Linux"
}

func prettyName(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	return parseOSRelease(bufio.NewScanner(f))
}

func parseOSRelease(sc *bufio.Scanner) string {
	for sc.Scan() {
		k, v, ok := strings.Cut(sc.Text(), "=")
		if ok && k == "PRETTY_NAME" {
			return strings.Trim(v, `"'`)
		}
	}
	return ""
}
