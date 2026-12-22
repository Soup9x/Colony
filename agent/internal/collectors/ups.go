package collectors

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Default addresses of the two UPS daemons, on this host.
const (
	NUTAddr     = "127.0.0.1:3493"
	ApcupsdAddr = "127.0.0.1:3551"
)

// UPS reads uninterruptible power supplies from the daemon that already watches them:
// NUT's upsd (LIST UPS / LIST VAR) or apcupsd's network information server (status). It only
// reads: it never logs in, sets a variable or sends a UPS command.
//
// It reads the UPSes added in Colony for this agent (the targets in the core's config), and,
// if the host turned that on itself (colony-agent settings --ups on), every UPS of the
// daemons on this host. With neither it opens no connection. The host can refuse it all
// (--ups off).
type UPS struct {
	// Local: the host turned on reading its own daemons.
	Local bool
	// NUT and Apcupsd are host:port; empty means the defaults on this host.
	NUT, Apcupsd string
	// Container: this is the Docker agent, whose localhost isn't the host's.
	Container bool
	// Timeout for each daemon (default 4 s).
	Timeout time.Duration

	targets []UPSTarget
}

// UPSTarget is a UPS added in Colony that this agent reads.
type UPSTarget struct {
	ID string `json:"id"`
	// Source is "nut" or "apcupsd".
	Source string `json:"source"`
	// Address is host:port; empty means the daemon on this host.
	Address string `json:"address,omitempty"`
	// Unit is the UPS's name on a NUT server; empty means its only one.
	Unit string `json:"unit,omitempty"`
}

var (
	targetID   = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	targetHost = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9._-]{0,251}[A-Za-z0-9])?$`)
)

// valid checks what Colony sent before anything is dialed.
func (t UPSTarget) valid() error {
	if !targetID.MatchString(t.ID) {
		return errors.New("bad id")
	}
	if t.Source != "nut" && t.Source != "apcupsd" {
		return errors.New("bad source")
	}
	if t.Unit != "" && !validUPSName(t.Unit) {
		return errors.New("bad UPS name")
	}
	if t.Address == "" {
		return nil
	}
	host, port, err := net.SplitHostPort(t.Address)
	if err != nil || (net.ParseIP(host) == nil && !targetHost.MatchString(host)) {
		return errors.New("bad address")
	}
	if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
		return errors.New("bad port")
	}
	return nil
}

// WithTargets returns this collector set to read the UPSes added in Colony.
func (u *UPS) WithTargets(raw json.RawMessage) (Collector, error) {
	var ts []UPSTarget
	if err := json.Unmarshal(raw, &ts); err != nil {
		return nil, err
	}
	if len(ts) > maxUnits {
		return nil, fmt.Errorf("%d UPSes for one agent (max %d)", len(ts), maxUnits)
	}
	for _, t := range ts {
		if err := t.valid(); err != nil {
			return nil, fmt.Errorf("UPS %.64q: %w", t.ID, err)
		}
	}
	c := *u
	c.targets = ts
	return &c, nil
}

// UPSUnit is one UPS. A number the daemon doesn't report is left out.
type UPSUnit struct {
	// Target is the id of the UPS in Colony; empty for one found on this host's own daemon.
	Target string `json:"target,omitempty"`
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

// UPSFailure is a UPS added in Colony that couldn't be read, and why.
type UPSFailure struct {
	// Target is empty when it is this host's own daemons that didn't answer.
	Target string `json:"target"`
	Error  string `json:"error"`
}

// UPSData is one reading: every UPS that answered, and the added ones that didn't.
type UPSData struct {
	Units  []UPSUnit    `json:"units"`
	Failed []UPSFailure `json:"failed,omitempty"`
}

func (u *UPS) Name() string { return "ups" }

// Version 2 reads the UPSes added in Colony; version 1 only had the host's own daemons.
func (u *UPS) Version() int { return 2 }

const (
	maxUnits    = 16
	maxUPSLines = 2000
	maxUPSField = 200
)

func (u *UPS) Collect(ctx context.Context) (any, error) {
	data := u.collectTargets(ctx)
	if !u.Local {
		return data, nil
	}
	units, err := u.collectLocal(ctx)
	if err != nil {
		if len(u.targets) == 0 {
			return nil, err
		}
		data.Failed = append(data.Failed, UPSFailure{Error: err.Error()})
		return data, nil
	}
	for _, unit := range units {
		if !u.targeted(unit) && len(data.Units) < 2*maxUnits {
			data.Units = append(data.Units, unit)
		}
	}
	return data, nil
}

func (u *UPS) timeout() time.Duration {
	if u.Timeout > 0 {
		return u.Timeout
	}
	return 4 * time.Second
}

// address is where a daemon is: the given address, or this host's own.
func (u *UPS) address(source, given string) string {
	switch {
	case given != "":
		return given
	case source == "nut" && u.NUT != "":
		return u.NUT
	case source == "nut":
		return NUTAddr
	case u.Apcupsd != "":
		return u.Apcupsd
	default:
		return ApcupsdAddr
	}
}

// targeted: a UPS of this host's own daemon that was also added in Colony is sent once.
func (u *UPS) targeted(unit UPSUnit) bool {
	for _, t := range u.targets {
		if t.Source == unit.Source && (t.Unit == "" || t.Unit == unit.Name) &&
			u.address(t.Source, t.Address) == u.address(unit.Source, "") {
			return true
		}
	}
	return false
}

// collectTargets reads the UPSes added in Colony, all at once: one that doesn't answer
// doesn't hold up the others.
func (u *UPS) collectTargets(ctx context.Context) UPSData {
	units := make([]*UPSUnit, len(u.targets))
	errs := make([]error, len(u.targets))
	var wg sync.WaitGroup
	for i, t := range u.targets {
		wg.Add(1)
		go func() {
			defer wg.Done()
			units[i], errs[i] = u.readTarget(ctx, t)
		}()
	}
	wg.Wait()
	data := UPSData{Units: []UPSUnit{}}
	for i, t := range u.targets {
		if errs[i] != nil {
			data.Failed = append(data.Failed, UPSFailure{Target: t.ID, Error: errs[i].Error()})
			continue
		}
		units[i].Target = t.ID
		data.Units = append(data.Units, *units[i])
	}
	return data
}

func (u *UPS) readTarget(ctx context.Context, t UPSTarget) (*UPSUnit, error) {
	addr := u.address(t.Source, t.Address)
	var unit *UPSUnit
	var err error
	name := "apcupsd"
	if t.Source == "nut" {
		name = "NUT"
		var units []UPSUnit
		units, err = readNUT(ctx, addr, u.timeout(), func(names []string) ([]string, error) {
			return pickUPS(names, t.Unit)
		})
		if err == nil {
			unit = &units[0]
		}
	} else {
		unit, err = readApcupsd(ctx, addr, u.timeout())
	}
	if err == nil {
		return unit, nil
	}
	hint := ""
	if u.Container && t.Address == "" {
		hint = ". This agent runs in Docker, so give the host's address"
	}
	return nil, fmt.Errorf("%s (%s): %s%s", name, addr, short(err), hint)
}

// pickUPS chooses the one UPS of a NUT server that was asked for.
func pickUPS(names []string, want string) ([]string, error) {
	if len(names) == 0 {
		return nil, errors.New("it has no UPS")
	}
	if want == "" {
		if len(names) == 1 {
			return names, nil
		}
		return nil, fmt.Errorf("it has several UPSes, so give the name of one: %s", strings.Join(names, ", "))
	}
	for _, n := range names {
		if n == want {
			return []string{n}, nil
		}
	}
	return nil, fmt.Errorf("it has no UPS named %s, only %s", want, strings.Join(names, ", "))
}

// collectLocal reads every UPS of the daemons on this host.
func (u *UPS) collectLocal(ctx context.Context) ([]UPSUnit, error) {
	nutAddr, apcAddr := u.address("nut", ""), u.address("apcupsd", "")
	units := []UPSUnit{}
	nut, nutErr := readNUT(ctx, nutAddr, u.timeout(), nil)
	units = append(units, nut...)
	apc, apcErr := readApcupsd(ctx, apcAddr, u.timeout())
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
	return units, nil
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

// readNUT reads the UPSes of a NUT server: all of them, or the ones pick chooses.
func readNUT(ctx context.Context, addr string, timeout time.Duration, pick func(names []string) ([]string, error)) ([]UPSUnit, error) {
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
	var names []string
	for _, line := range list {
		words, _, ok := nutQuoted(line, 2)
		if ok && words[0] == "UPS" && validUPSName(words[1]) && len(names) < maxUnits {
			names = append(names, words[1])
		}
	}
	if pick != nil {
		if names, err = pick(names); err != nil {
			return nil, err
		}
	}
	var units []UPSUnit
	for _, name := range names {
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
