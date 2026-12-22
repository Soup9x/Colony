package collectors

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"sort"
	"strings"
	"testing"
	"time"
)

// serve runs handle for every connection to a listener on this host and returns its address.
func serve(t *testing.T, handle func(net.Conn)) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() { defer c.Close(); handle(c) }()
		}
	}()
	return ln.Addr().String()
}

// closed is an address nothing listens on.
func closed(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close()
	return addr
}

// fakeUpsd answers LIST UPS and LIST VAR like upsd, and records what it was sent.
func fakeUpsd(t *testing.T, vars map[string][]string, sent *[]string) string {
	return serve(t, func(c net.Conn) {
		r := bufio.NewReader(c)
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				return
			}
			line = strings.TrimSpace(line)
			if sent != nil {
				*sent = append(*sent, line)
			}
			switch {
			case line == "LIST UPS":
				fmt.Fprint(c, "BEGIN LIST UPS\n")
				for _, name := range []string{"rack", "desk", "bad name;x"} {
					if _, ok := vars[name]; ok || name == "bad name;x" {
						fmt.Fprintf(c, "UPS %s \"A \\\"quoted\\\" description\"\n", name)
					}
				}
				fmt.Fprint(c, "END LIST UPS\n")
			case strings.HasPrefix(line, "LIST VAR "):
				name := strings.TrimPrefix(line, "LIST VAR ")
				if vars[name] == nil {
					fmt.Fprint(c, "ERR DRIVER-NOT-CONNECTED\n")
					continue
				}
				fmt.Fprintf(c, "BEGIN LIST VAR %s\n", name)
				for _, v := range vars[name] {
					k, val, _ := strings.Cut(v, "=")
					fmt.Fprintf(c, "VAR %s %s \"%s\"\n", name, k, val)
				}
				fmt.Fprintf(c, "END LIST VAR %s\n", name)
			case line == "LOGOUT":
				return
			default:
				fmt.Fprint(c, "ERR UNKNOWN-COMMAND\n")
			}
		}
	})
}

func fakeApcupsd(t *testing.T, lines []string) string {
	return serve(t, func(c net.Conn) {
		var size [2]byte
		if _, err := io.ReadFull(c, size[:]); err != nil {
			return
		}
		cmd := make([]byte, binary.BigEndian.Uint16(size[:]))
		if _, err := io.ReadFull(c, cmd); err != nil || string(cmd) != "status" {
			return
		}
		for _, l := range lines {
			l += "\n"
			binary.BigEndian.PutUint16(size[:], uint16(len(l)))
			c.Write(size[:])
			io.WriteString(c, l)
		}
		c.Write([]byte{0, 0})
	})
}

func val(p *float64) float64 {
	if p == nil {
		return -1
	}
	return *p
}

func collectUPS(t *testing.T, u *UPS) UPSData {
	t.Helper()
	u.Timeout = 2 * time.Second
	d, err := u.Collect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return d.(UPSData)
}

func TestUPSReadsNUT(t *testing.T) {
	var sent []string
	nut := fakeUpsd(t, map[string][]string{
		"rack": {
			"ups.status=OL CHRG", "ups.mfr=APC", "ups.model=Smart-UPS 1500", "battery.charge=87",
			"battery.runtime=2520", "ups.load=24", "input.voltage=231.4", "battery.voltage=26.8",
			"ups.realpower.nominal=1000",
		},
		"desk": {"ups.status=OB DISCHRG LB RB", "battery.charge=9", "ups.realpower=140"},
	}, &sent)
	d := collectUPS(t, &UPS{Local: true, NUT: nut, Apcupsd: closed(t)})
	if len(d.Units) != 2 {
		t.Fatalf("units: %+v", d.Units)
	}
	rack, desk := d.Units[0], d.Units[1]
	if rack.Name != "rack" || rack.Source != "nut" || rack.State != "online" || rack.Model != "APC Smart-UPS 1500" {
		t.Errorf("rack: %+v", rack)
	}
	if val(rack.ChargePct) != 87 || val(rack.RuntimeSec) != 2520 || val(rack.LoadPct) != 24 ||
		val(rack.InputV) != 231.4 || val(rack.BatteryV) != 26.8 || val(rack.OutputV) != -1 {
		t.Errorf("rack numbers: %+v", rack)
	}
	if val(rack.PowerW) != 240 { // 24 % of 1000 W
		t.Errorf("rack power: %v", val(rack.PowerW))
	}
	if desk.State != "lowBattery" || !desk.ReplaceBattery || val(desk.PowerW) != 140 ||
		strings.Join(sortedFlags(desk.Flags), " ") != "DISCHRG LB OB RB" {
		t.Errorf("desk: %+v", desk)
	}
	// Only reads, and never a name it didn't check.
	for _, s := range sent {
		if s != "LIST UPS" && s != "LIST VAR rack" && s != "LIST VAR desk" && s != "LOGOUT" {
			t.Errorf("sent %q", s)
		}
	}
}

func TestUPSKeepsAUPSWhoseDriverIsDown(t *testing.T) {
	nut := fakeUpsd(t, map[string][]string{"rack": nil, "desk": {"ups.status=OB"}}, nil)
	d := collectUPS(t, &UPS{Local: true, NUT: nut, Apcupsd: closed(t)})
	if len(d.Units) != 2 || d.Units[0].State != "unknown" || d.Units[1].State != "onBattery" {
		t.Fatalf("units: %+v", d.Units)
	}
}

func TestUPSReadsApcupsd(t *testing.T) {
	apc := fakeApcupsd(t, []string{
		"APC      : 001,036,0879", "UPSNAME  : closet", "MODEL    : Back-UPS ES 700G",
		"STATUS   : ONBATT ", "LINEV    : 0.0 Volts", "LOADPCT  : 20.0 Percent",
		"BCHARGE  : 64.0 Percent", "TIMELEFT : 18.5 Minutes", "BATTV    : 12.9 Volts",
		"NOMPOWER : 405 Watts", "END APC  : 2026-01-01 00:00:00 +0000",
	})
	d := collectUPS(t, &UPS{Local: true, NUT: closed(t), Apcupsd: apc})
	if len(d.Units) != 1 {
		t.Fatalf("units: %+v", d.Units)
	}
	u := d.Units[0]
	if u.Name != "closet" || u.Source != "apcupsd" || u.State != "onBattery" || u.Model != "Back-UPS ES 700G" {
		t.Errorf("unit: %+v", u)
	}
	if val(u.ChargePct) != 64 || val(u.RuntimeSec) != 1110 || val(u.LoadPct) != 20 ||
		val(u.InputV) != 0 || val(u.NominalW) != 405 || val(u.PowerW) != 81 {
		t.Errorf("numbers: %+v", u)
	}
}

func TestUPSBothDaemonsAndNeither(t *testing.T) {
	nut := fakeUpsd(t, map[string][]string{"rack": {"ups.status=OL"}}, nil)
	apc := fakeApcupsd(t, []string{"UPSNAME  : closet", "STATUS   : ONLINE"})
	d := collectUPS(t, &UPS{Local: true, NUT: nut, Apcupsd: apc})
	if len(d.Units) != 2 || d.Units[0].Source != "nut" || d.Units[1].State != "online" {
		t.Fatalf("units: %+v", d.Units)
	}
	u := &UPS{Local: true, NUT: closed(t), Apcupsd: closed(t), Timeout: time.Second}
	if _, err := u.Collect(context.Background()); err == nil || !strings.Contains(err.Error(), "no UPS daemon answered") {
		t.Fatalf("want an error, got %v", err)
	}
}

func TestUPSGivesUpOnADaemonThatNeverFinishes(t *testing.T) {
	stuck := serve(t, func(c net.Conn) {
		fmt.Fprint(c, "BEGIN LIST UPS\n")
		time.Sleep(3 * time.Second)
	})
	u := &UPS{Local: true, NUT: stuck, Apcupsd: closed(t), Timeout: 300 * time.Millisecond}
	start := time.Now()
	if _, err := u.Collect(context.Background()); err == nil {
		t.Fatal("want an error")
	}
	if time.Since(start) > 2*time.Second {
		t.Fatalf("took %v", time.Since(start))
	}
}

func withTargets(t *testing.T, u *UPS, ts ...UPSTarget) *UPS {
	t.Helper()
	raw, _ := json.Marshal(ts)
	c, err := u.WithTargets(raw)
	if err != nil {
		t.Fatal(err)
	}
	return c.(*UPS)
}

func TestUPSReadsTheOnesAddedInColony(t *testing.T) {
	var sent []string
	nut := fakeUpsd(t, map[string][]string{"rack": {"ups.status=OL"}, "desk": {"ups.status=OB"}}, &sent)
	one := fakeUpsd(t, map[string][]string{"rack": {"ups.status=OL"}}, nil)
	apc := fakeApcupsd(t, []string{"UPSNAME  : closet", "STATUS   : ONLINE"})
	d := collectUPS(t, withTargets(t, &UPS{},
		UPSTarget{ID: "a", Source: "nut", Address: nut, Unit: "desk"},
		UPSTarget{ID: "b", Source: "nut", Address: one},
		UPSTarget{ID: "c", Source: "apcupsd", Address: apc},
		UPSTarget{ID: "several", Source: "nut", Address: nut},
		UPSTarget{ID: "other", Source: "nut", Address: nut, Unit: "attic"},
		UPSTarget{ID: "gone", Source: "nut", Address: closed(t)},
	))
	got := []string{}
	for _, u := range d.Units {
		got = append(got, u.Target+":"+u.Name+":"+u.State)
	}
	if strings.Join(got, " ") != "a:desk:onBattery b:rack:online c:closet:online" {
		t.Errorf("units: %v", got)
	}
	if len(d.Failed) != 3 || !strings.Contains(d.Failed[0].Error, "give the name of one: rack, desk") ||
		!strings.Contains(d.Failed[1].Error, "no UPS named attic") || d.Failed[2].Target != "gone" {
		t.Errorf("failed: %+v", d.Failed)
	}
	for _, s := range sent {
		if s != "LIST UPS" && s != "LIST VAR desk" && s != "LOGOUT" {
			t.Errorf("sent %q", s)
		}
	}
}

func TestUPSOpensNothingItWasNotAskedTo(t *testing.T) {
	var sent []string
	nut := fakeUpsd(t, map[string][]string{"rack": {"ups.status=OL"}}, &sent)
	if d := collectUPS(t, &UPS{NUT: nut, Apcupsd: nut}); len(d.Units) != 0 || len(sent) != 0 {
		t.Errorf("units %+v, sent %v", d.Units, sent)
	}
}

func TestUPSOfThisHostAddedInColonyIsSentOnce(t *testing.T) {
	nut := fakeUpsd(t, map[string][]string{"rack": {"ups.status=OL"}, "desk": {"ups.status=OL"}}, nil)
	u := &UPS{Local: true, NUT: nut, Apcupsd: closed(t)}
	d := collectUPS(t, withTargets(t, u, UPSTarget{ID: "a", Source: "nut", Unit: "rack"}))
	if len(d.Units) != 2 || d.Units[0].Target != "a" || d.Units[1].Name != "desk" || d.Units[1].Target != "" {
		t.Errorf("units: %+v", d.Units)
	}
}

func TestUPSSaysWhenTheHostsOwnDaemonsFail(t *testing.T) {
	apc := fakeApcupsd(t, []string{"UPSNAME  : closet", "STATUS   : ONLINE"})
	u := &UPS{Local: true, NUT: closed(t), Apcupsd: closed(t)}
	d := collectUPS(t, withTargets(t, u, UPSTarget{ID: "a", Source: "apcupsd", Address: apc}))
	if len(d.Units) != 1 || len(d.Failed) != 1 || d.Failed[0].Target != "" {
		t.Errorf("%+v", d)
	}
}

func TestUPSTargetsAreChecked(t *testing.T) {
	for _, bad := range []UPSTarget{
		{ID: "A b", Source: "nut"},
		{ID: "a", Source: "snmp"},
		{ID: "a", Source: "nut", Unit: "x\nSET VAR"},
		{ID: "a", Source: "nut", Address: "nas"},
		{ID: "a", Source: "nut", Address: "nas/x:3493"},
		{ID: "a", Source: "nut", Address: "nas:0"},
		{ID: "a", Source: "nut", Address: ":3493"},
	} {
		raw, _ := json.Marshal([]UPSTarget{bad})
		if _, err := (&UPS{}).WithTargets(raw); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
	for _, addr := range []string{"nas:3493", "10.0.0.2:3493", "[fd00::1]:3493", "nas.lan:1"} {
		if err := (UPSTarget{ID: "a", Source: "nut", Address: addr}).valid(); err != nil {
			t.Errorf("%s: %v", addr, err)
		}
	}
	raw, _ := json.Marshal(make([]UPSTarget, maxUnits+1))
	if _, err := (&UPS{}).WithTargets(raw); err == nil {
		t.Error("accepted too many")
	}
}

// sortedFlags: flags in a stable order.
func sortedFlags(f []string) []string {
	out := append([]string(nil), f...)
	sort.Strings(out)
	return out
}
