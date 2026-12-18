// Package dc detects whether this host is a domain controller. Self-update and actions
// default to off there: a DC is the most valuable host on a network, so Colony shouldn't be
// able to replace software or change anything on it unless someone on the host opts in.
package dc

import (
	"bufio"
	"io"
	"os"
	"strings"
)

// EnvForce makes the agent treat the host as a domain controller (for testing the
// restrictions; it can only turn things off).
const EnvForce = "COLONY_AGENT_DOMAIN_CONTROLLER"

// Detect reports whether this host is a domain controller, and how it was detected.
func Detect() (bool, string) {
	if v := strings.ToLower(os.Getenv(EnvForce)); v == "1" || v == "true" || v == "yes" {
		return true, EnvForce + " is set"
	}
	return detect()
}

// sambaConfigs are where Samba keeps smb.conf on Linux (packages, source builds) and FreeBSD.
var sambaConfigs = []string{
	"/etc/samba/smb.conf",
	"/usr/local/samba/etc/smb.conf",
	"/usr/local/etc/smb4.conf",
	"/usr/local/etc/smb.conf",
}

func detectSamba() (bool, string) {
	for _, p := range sambaConfigs {
		f, err := os.Open(p)
		if err != nil {
			continue
		}
		ok := sambaIsDC(f)
		_ = f.Close()
		if ok {
			return true, "Samba domain controller (" + p + ")"
		}
	}
	return false, ""
}

// sambaIsDC reads smb.conf and reports whether `server role` is a domain controller role
// (Active Directory, or a classic NT4 primary/backup DC).
func sambaIsDC(r io.Reader) bool {
	sc := bufio.NewScanner(r)
	global := true // settings before any section header are global
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || line[0] == '#' || line[0] == ';' {
			continue
		}
		if line[0] == '[' {
			global = strings.EqualFold(strings.Trim(line, "[] \t"), "global")
			continue
		}
		key, val, ok := strings.Cut(line, "=")
		if !ok || !global {
			continue
		}
		if strings.Join(strings.Fields(strings.ToLower(key)), " ") != "server role" {
			continue
		}
		v := strings.Join(strings.Fields(strings.ToLower(val)), " ")
		return v == "dc" || strings.Contains(v, "domain controller")
	}
	return false
}
