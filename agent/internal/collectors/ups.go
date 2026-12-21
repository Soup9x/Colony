package collectors

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"time"
)

// Default addresses of the two UPS daemons, on this host.
const (
	NUTAddr     = "127.0.0.1:3493"
	ApcupsdAddr = "127.0.0.1:3551"
)

// UPS reads the uninterruptible power supplies a daemon on this host already watches:
// NUT's upsd (LIST UPS / LIST VAR) and apcupsd's network information server (status). It
// only reads: it never logs in, sets a variable or sends a UPS command. It is off unless
// turned on on the host (colony-agent settings --ups on).
type UPS struct {
	// NUT and Apcupsd are host:port; empty means the defaults on this host.
	NUT, Apcupsd string
	// Timeout for each daemon (default 4 s).
	Timeout time.Duration
}

// UPSUnit is one UPS. A number the daemon doesn't report is left out.
type UPSUnit struct {
	// Name is the daemon's name for it (ups.conf, UPSNAME).
	Name string `json:"name"`
	// Source is "nut" or "apcupsd".
	Source string `json:"source"`
	Model  string `json:"model,omitempty"`
	// State is online, onBattery, lowBattery or unknown (the driver lost the UPS).
	State string `json:"state"`
	// Flags are the daemon's own status words (NUT: OL, OB, LB, CHRG…; apcupsd: ONLINE…).
	Flags []string `json:"flags"`
	// ReplaceBattery: the UPS asks for a new battery.
	ReplaceBattery bool     `json:"replaceBattery,omitempty"`
	ChargePct      *float64 `json:"chargePct,omitempty"`
	RuntimeSec     *float64 `json:"runtimeSec,omitempty"`
	LoadPct        *float64 `json:"loadPct,omitempty"`
	InputV         *float64 `json:"inputV,omitempty"`
	OutputV        *float64 `json:"outputV,omitempty"`
	BatteryV       *float64 `json:"batteryV,omitempty"`
	// PowerW is what the load draws now; NominalW what the UPS is built for.
	PowerW   *float64 `json:"powerW,omitempty"`
	NominalW *float64 `json:"nominalW,omitempty"`
}

// UPSData is one reading: every UPS of every daemon that answered.
type UPSData struct {
	Units []UPSUnit `json:"units"`
}

func (u *UPS) Name() string { return "ups" }
func (u *UPS) Version() int { return 1 }

const (
	maxUnits    = 16
	maxUPSLines = 2000
	maxUPSField = 200
)

func (u *UPS) Collect(ctx context.Context) (any, error) {
	timeout := u.Timeout
	if timeout <= 0 {
		timeout = 4 * time.Second
	}
	nutAddr, apcAddr := u.NUT, u.Apcupsd
	if nutAddr == "" {
		nutAddr = NUTAddr
	}
	if apcAddr == "" {
		apcAddr = ApcupsdAddr
	}
	units := []UPSUnit{}
	nut, nutErr := readNUT(ctx, nutAddr, timeout)
	units = append(units, nut...)
	apc, apcErr := readApcupsd(ctx, apcAddr, timeout)
	if apc != nil {
		units = append(units, *apc)
	}
	if nutErr != nil && apcErr != nil {
		return nil, fmt.Errorf("no UPS daemon answered: NUT (%s): %v; apcupsd (%s): %v",
			nutAddr, short(nutErr), apcAddr, short(apcErr))
	}
	if len(units) > maxUnits {
		units = units[:maxUnits]
	}
	return UPSData{Units: units}, nil
}

func short(err error) string {
	var op *net.OpError
	if errors.As(err, &op) && op.Err != nil {
		return op.Err.Error()
	}
	return err.Error()
}

func dialUPS(ctx context.Context, addr string, timeout time.Duration) (net.Conn, error) {
	d := net.Dialer{Timeout: timeout}
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	_ = conn.SetDeadline(time.Now().Add(timeout))
	return conn, nil
}

func clipField(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > maxUPSField {
		s = s[:maxUPSField]
	}
	return s
}

// number reads the leading number of "100.0 Percent" or "230.1".
func number(s string) *float64 {
	f := strings.Fields(s)
	if len(f) == 0 {
		return nil
	}
	v, err := strconv.ParseFloat(f[0], 64)
	if err != nil || v != v || v > 1e12 || v < -1e12 {
		return nil
	}
	return &v
}

// ── NUT ────────────────────────────────────────────────────────────────────────────────

// nutList sends one LIST command and returns the lines between BEGIN and END.
func nutList(conn net.Conn, r *bufio.Reader, what string) ([]string, error) {
	if _, err := fmt.Fprintf(conn, "LIST %s\n", what); err != nil {
		return nil, err
	}
	var lines []string
	for i := 0; i < maxUPSLines; i++ {
		line, err := r.ReadString('\n')
		if err != nil {
			return nil, err
		}
		line = strings.TrimRight(line, "\r\n")
		switch {
		case strings.HasPrefix(line, "ERR"):
			return nil, fmt.Errorf("upsd: %s", clipField(line))
		case strings.HasPrefix(line, "BEGIN LIST"):
		case strings.HasPrefix(line, "END LIST"):
			return lines, nil
		default:
			lines = append(lines, line)
		}
	}
	return nil, errors.New("upsd: the answer is too long")
}

// nutQuoted splits `VAR su700 ups.mfr "APC"` after n plain words: the words, then the
// quoted value (with \" and \\ unescaped).
func nutQuoted(line string, n int) ([]string, string, bool) {
	rest := line
	words := make([]string, 0, n)
	for i := 0; i < n; i++ {
		rest = strings.TrimLeft(rest, " ")
		sp := strings.IndexByte(rest, ' ')
		if sp < 0 {
			return nil, "", false
		}
		words = append(words, rest[:sp])
		rest = rest[sp+1:]
	}
	rest = strings.TrimSpace(rest)
	if len(rest) < 2 || rest[0] != '"' || rest[len(rest)-1] != '"' {
		return nil, "", false
	}
	v := rest[1 : len(rest)-1]
	v = strings.ReplaceAll(strings.ReplaceAll(v, `\"`, `"`), `\\`, `\`)
	return words, v, true
}

// validUPSName: what upsd allows in a name is narrower than this; nothing else goes on the wire.
func validUPSName(s string) bool {
	if s == "" || len(s) > 64 {
		return false
	}
	for _, c := range s {
		ok := c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' ||
			c == '-' || c == '_' || c == '.'
		if !ok {
			return false
		}
	}
	return true
}

func readNUT(ctx context.Context, addr string, timeout time.Duration) ([]UPSUnit, error) {
	conn, err := dialUPS(ctx, addr, timeout)
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	r := bufio.NewReaderSize(conn, 4096)
	list, err := nutList(conn, r, "UPS")
	if err != nil {
		return nil, err
	}
	var units []UPSUnit
	for _, line := range list {
		words, _, ok := nutQuoted(line, 2)
		if !ok || words[0] != "UPS" || !validUPSName(words[1]) {
			continue
		}
		if len(units) >= maxUnits {
			break
		}
		name := words[1]
		vars := map[string]string{}
		lines, err := nutList(conn, r, "VAR "+name)
		if err != nil {
			// The driver isn't running (ERR DRIVER-NOT-CONNECTED, DATA-STALE): say so, go on.
			units = append(units, UPSUnit{Name: name, Source: "nut", State: "unknown", Flags: []string{}})
			if _, isNet := err.(net.Error); isNet || errors.Is(err, io.EOF) {
				return units, nil
			}
			continue
		}
		for _, l := range lines {
			w, v, ok := nutQuoted(l, 3)
			if ok && w[0] == "VAR" {
				vars[w[2]] = v
			}
		}
		units = append(units, nutUnit(name, vars))
	}
	_, _ = io.WriteString(conn, "LOGOUT\n")
	return units, nil
}

func nutUnit(name string, v map[string]string) UPSUnit {
	first := func(keys ...string) string {
		for _, k := range keys {
			if s := strings.TrimSpace(v[k]); s != "" {
				return s
			}
		}
		return ""
	}
	flags := strings.Fields(v["ups.status"])
	if len(flags) > 12 {
		flags = flags[:12]
	}
	for i := range flags {
		flags[i] = clipField(flags[i])
	}
	has := func(f string) bool {
		for _, x := range flags {
			if x == f {
				return true
			}
		}
		return false
	}
	state := "unknown"
	switch {
	case has("LB") && has("OB"), has("FSD"):
		state = "lowBattery"
	case has("OB"):
		state = "onBattery"
	case has("OL"):
		state = "online"
	}
	u := UPSUnit{
		Name:           name,
		Source:         "nut",
		Model:          clipField(strings.TrimSpace(first("ups.mfr", "device.mfr") + " " + first("ups.model", "device.model"))),
		State:          state,
		Flags:          flags,
		ReplaceBattery: has("RB"),
		ChargePct:      number(v["battery.charge"]),
		RuntimeSec:     number(v["battery.runtime"]),
		LoadPct:        number(v["ups.load"]),
		InputV:         number(v["input.voltage"]),
		OutputV:        number(v["output.voltage"]),
		BatteryV:       number(v["battery.voltage"]),
		PowerW:         number(first("ups.realpower", "output.realpower")),
		NominalW:       number(v["ups.realpower.nominal"]),
	}
	if u.Flags == nil {
		u.Flags = []string{}
	}
	fillPower(&u)
	return u
}

// fillPower works out the draw from the load when the UPS only reports that.
func fillPower(u *UPSUnit) {
	if u.PowerW == nil && u.LoadPct != nil && u.NominalW != nil && *u.NominalW > 0 {
		w := *u.NominalW * *u.LoadPct / 100
		u.PowerW = &w
	}
}

// ── apcupsd ────────────────────────────────────────────────────────────────────────────

// readApcupsd asks the network information server for "status": records of a 2-byte
// length and that many bytes ("KEY      : value\n"), ended by a record of length 0.
func readApcupsd(ctx context.Context, addr string, timeout time.Duration) (*UPSUnit, error) {
	conn, err := dialUPS(ctx, addr, timeout)
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	const cmd = "status"
	req := make([]byte, 2+len(cmd))
	binary.BigEndian.PutUint16(req, uint16(len(cmd)))
	copy(req[2:], cmd)
	if _, err := conn.Write(req); err != nil {
		return nil, err
	}
	r := bufio.NewReaderSize(conn, 4096)
	vars := map[string]string{}
	for i := 0; i < maxUPSLines; i++ {
		var size [2]byte
		if _, err := io.ReadFull(r, size[:]); err != nil {
			return nil, err
		}
		n := int(binary.BigEndian.Uint16(size[:]))
		if n == 0 {
			return apcUnit(vars), nil
		}
		buf := make([]byte, n)
		if _, err := io.ReadFull(r, buf); err != nil {
			return nil, err
		}
		if k, val, ok := strings.Cut(string(buf), ":"); ok {
			vars[strings.TrimSpace(k)] = strings.TrimSpace(val)
		}
	}
	return nil, errors.New("apcupsd: the answer is too long")
}

func apcUnit(v map[string]string) *UPSUnit {
	flags := strings.Fields(v["STATUS"])
	if len(flags) > 12 {
		flags = flags[:12]
	}
	for i := range flags {
		flags[i] = clipField(flags[i])
	}
	has := func(f string) bool {
		for _, x := range flags {
			if x == f {
				return true
			}
		}
		return false
	}
	state := "unknown"
	switch {
	case has("ONBATT") && has("LOWBATT"), has("SHUTTING"):
		state = "lowBattery"
	case has("ONBATT"):
		state = "onBattery"
	case has("ONLINE"):
		state = "online"
	}
	name := clipField(v["UPSNAME"])
	if !validUPSName(name) {
		name = "apcupsd"
	}
	u := &UPSUnit{
		Name:           name,
		Source:         "apcupsd",
		Model:          clipField(v["MODEL"]),
		State:          state,
		Flags:          flags,
		ReplaceBattery: has("REPLACEBATT"),
		ChargePct:      number(v["BCHARGE"]),
		LoadPct:        number(v["LOADPCT"]),
		InputV:         number(v["LINEV"]),
		OutputV:        number(v["OUTPUTV"]),
		BatteryV:       number(v["BATTV"]),
		NominalW:       number(v["NOMPOWER"]),
	}
	if u.Flags == nil {
		u.Flags = []string{}
	}
	if m := number(v["TIMELEFT"]); m != nil { // minutes
		s := *m * 60
		u.RuntimeSec = &s
	}
	fillPower(u)
	return u
}
