package collectors

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

const scanJSON = `{"devices":[
 {"name":"/dev/sda","info_name":"/dev/sda [SAT]","type":"sat","protocol":"ATA"},
 {"name":"/dev/sdb","info_name":"/dev/sdb [SAT]","type":"sat","protocol":"ATA"},
 {"name":"/dev/sdc","info_name":"/dev/sdc","type":"scsi","protocol":"SCSI"},
 {"name":"/dev/nvme0","info_name":"/dev/nvme0","type":"nvme","protocol":"NVMe"},
 {"name":"/dev/sdd","type":"sat"},
 {"name":"-x /dev/evil","type":"sat"},
 {"name":"/dev/sde","type":"--all"},
 {"name":"/dev/sda","type":"sat"}
]}`

// A failing spinning disk: SMART says no, sectors reallocated and pending.
const hddJSON = `{"smartctl":{"exit_status":24,"messages":[]},
 "device":{"name":"/dev/sda","type":"sat","protocol":"ATA"},
 "model_name":"Example HDD 4TB","serial_number":"SERIAL-A","firmware_version":"FW1",
 "user_capacity":{"blocks":7814037168,"bytes":4000787030016},"rotation_rate":5400,
 "smart_status":{"passed":false},"temperature":{"current":41},"power_on_time":{"hours":43210},
 "ata_smart_attributes":{"table":[
  {"id":5,"name":"Reallocated_Sector_Ct","value":90,"worst":90,"thresh":36,"raw":{"value":120,"string":"120"}},
  {"id":197,"name":"Current_Pending_Sector","value":100,"raw":{"value":8,"string":"8"}},
  {"id":198,"name":"Offline_Uncorrectable","value":100,"raw":{"value":0,"string":"0"}},
  {"id":231,"name":"Temperature_Celsius","value":40,"raw":{"value":41,"string":"41"}}]}}`

// A healthy SATA SSD with 7% of its life used.
const ssdJSON = `{"smartctl":{"exit_status":0},"device":{"protocol":"ATA"},
 "model_name":"Example SSD 1TB","serial_number":"SERIAL-B","user_capacity":{"bytes":1000204886016},
 "rotation_rate":0,"smart_status":{"passed":true},"temperature":{"current":33},
 "power_on_time":{"hours":900},
 "ata_smart_attributes":{"table":[
  {"id":5,"value":100,"raw":{"value":0}},
  {"id":177,"name":"Wear_Leveling_Count","value":93,"raw":{"value":51}}]}}`

const scsiJSON = `{"smartctl":{"exit_status":0},"device":{"protocol":"SCSI"},
 "scsi_model_name":"Example SAS","smart_status":{"passed":true},
 "temperature":{"current":38},"scsi_grown_defect_list":3}`

const nvmeJSON = `{"smartctl":{"exit_status":0},"device":{"name":"/dev/nvme0","type":"nvme","protocol":"NVMe"},
 "model_name":"Example NVMe 2TB","serial_number":"SERIAL-N","firmware_version":"3B",
 "user_capacity":{"bytes":2000398934016},"smart_status":{"passed":true,"nvme":{"value":0}},
 "nvme_smart_health_information_log":{"critical_warning":0,"temperature":47,"available_spare":100,
  "available_spare_threshold":10,"percentage_used":12,"media_errors":0,"power_on_hours":5000},
 "temperature":{"current":47},"power_on_time":{"hours":5000}}`

type fakeRun struct {
	calls []string
}

func (f *fakeRun) run(_ context.Context, bin string, args ...string) ([]byte, int, error) {
	f.calls = append(f.calls, filepath.Base(bin)+" "+strings.Join(args, " "))
	if filepath.Base(bin) == "zpool" {
		return []byte("tank\tDEGRADED\t7965008756736\t3982504378368\nbackup\tONLINE\t1000000000000\t1\nold\tFAULTED\t-\t-\n"), 0, nil
	}
	last := args[len(args)-1]
	switch {
	case args[0] == "--scan":
		return []byte(scanJSON), 0, nil
	case last == "/dev/sda":
		return []byte(hddJSON), 24, nil
	case last == "/dev/sdb":
		return []byte(ssdJSON), 0, nil
	case last == "/dev/sdc":
		return []byte(scsiJSON), 0, nil
	case last == "/dev/nvme0":
		return []byte(nvmeJSON), 0, nil
	case last == "/dev/sdd":
		return []byte(`{"smartctl":{"messages":[{"string":"Device is in STANDBY mode, exit(255)","severity":"information"}]}}`), 255, nil
	}
	return nil, -1, errors.New("unexpected call")
}

func f64(v float64) *float64 { return &v }

func TestDisksReadsDrivesAndPools(t *testing.T) {
	mdstat := filepath.Join(t.TempDir(), "mdstat")
	if err := os.WriteFile(mdstat, []byte(`Personalities : [raid1] [raid6] [raid5] [raid4]
md0 : active raid1 sdb1[1] sda1[0]
      976630464 blocks super 1.2 [2/2] [UU]
      bitmap: 0/8 pages [0KB], 65536KB chunk

md1 : active raid5 sdf1[3] sde1[1] sdd1[0]
      1953260544 blocks super 1.2 level 5, 512k chunk, algorithm 2 [3/2] [UU_]
      [==>..................]  recovery = 12.6% (123456/976630272) finish=127.5min speed=33440K/sec

md2 : active (auto-read-only) raid1 sdg1[0]
      1046528 blocks super 1.2 [2/1] [U_]

md3 : inactive sdh1[0](S)
      976630464 blocks super 1.2

md4 : active raid1 sdj1[1] sdi1[0]
      1046528 blocks [2/2] [UU]
      [=>...................]  check =  5.0% (52326/1046528) finish=0.3min speed=52326K/sec

unused devices: <none>
`), 0o644); err != nil {
		t.Fatal(err)
	}
	fr := &fakeRun{}
	d := &Disks{run: fr.run, find: func(n string) string { return "/usr/sbin/" + n }, mdstat: mdstat}
	got, err := d.Collect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	data := got.(DisksData)
	if !data.Smartctl {
		t.Fatal("smartctl not reported as found")
	}

	// Nothing but the fixed arguments and names from the scan that are plain device paths:
	// no duplicate, no name or type that reads as an option.
	wantCalls := []string{
		"smartctl --scan -j",
		"smartctl -j -n standby,255 -i -H -A -d sat /dev/sda",
		"smartctl -j -n standby,255 -i -H -A -d sat /dev/sdb",
		"smartctl -j -n standby,255 -i -H -A -d scsi /dev/sdc",
		"smartctl -j -n standby,255 -i -H -A -d nvme /dev/nvme0",
		"smartctl -j -n standby,255 -i -H -A -d sat /dev/sdd",
		"zpool list -H -p -o name,health,size,allocated",
	}
	if !reflect.DeepEqual(fr.calls, wantCalls) {
		t.Fatalf("calls:\n%s", strings.Join(fr.calls, "\n"))
	}

	no, yes := false, true
	wantDrives := []Drive{
		{Name: "/dev/sda", Type: "sat", Kind: "hdd", Model: "Example HDD 4TB", Serial: "SERIAL-A", Firmware: "FW1",
			SizeB: f64(4000787030016), Passed: &no, TempC: f64(41), PowerOnHours: f64(43210),
			Reallocated: f64(120), Pending: f64(8), Uncorrectable: f64(0)},
		{Name: "/dev/sdb", Type: "sat", Kind: "ssd", Model: "Example SSD 1TB", Serial: "SERIAL-B",
			SizeB: f64(1000204886016), Passed: &yes, TempC: f64(33), PowerOnHours: f64(900),
			Reallocated: f64(0), WearPct: f64(7)},
		{Name: "/dev/sdc", Type: "scsi", Kind: "unknown", Model: "Example SAS", Passed: &yes, TempC: f64(38),
			Reallocated: f64(3)},
		{Name: "/dev/nvme0", Type: "nvme", Kind: "nvme", Model: "Example NVMe 2TB", Serial: "SERIAL-N", Firmware: "3B",
			SizeB: f64(2000398934016), Passed: &yes, TempC: f64(47), PowerOnHours: f64(5000),
			MediaErrors: f64(0), CriticalWarning: f64(0), WearPct: f64(12), SparePct: f64(100), SpareMinPct: f64(10)},
		{Name: "/dev/sdd", Type: "sat", Kind: "unknown", Standby: true},
	}
	if !reflect.DeepEqual(data.Drives, wantDrives) {
		t.Fatalf("drives:\n got %+v\nwant %+v", data.Drives, wantDrives)
	}

	type brief struct {
		name, kind, level, state string
		active, devices          int
		progress                 float64
	}
	var pools []brief
	for _, p := range data.Pools {
		b := brief{name: p.Name, kind: p.Kind, level: p.Level, state: p.State}
		if p.Devices != nil {
			b.devices, b.active = *p.Devices, *p.Active
		}
		if p.ProgressPct != nil {
			b.progress = *p.ProgressPct
		}
		pools = append(pools, b)
	}
	wantPools := []brief{
		{name: "tank", kind: "zfs", state: "degraded"},
		{name: "backup", kind: "zfs", state: "online"},
		{name: "old", kind: "zfs", state: "faulted"},
		{name: "md0", kind: "md", level: "raid1", state: "online", active: 2, devices: 2},
		{name: "md1", kind: "md", level: "raid5", state: "rebuilding", active: 2, devices: 3, progress: 12.6},
		{name: "md2", kind: "md", level: "raid1", state: "degraded", active: 1, devices: 2},
		{name: "md3", kind: "md", state: "faulted"},
		{name: "md4", kind: "md", level: "raid1", state: "online", active: 2, devices: 2, progress: 5},
	}
	if !reflect.DeepEqual(pools, wantPools) {
		t.Fatalf("pools:\n got %+v\nwant %+v", pools, wantPools)
	}
	if tank := data.Pools[0]; *tank.SizeB != 7965008756736 || *tank.UsedB != 3982504378368 || tank.Health != "DEGRADED" {
		t.Fatalf("tank: %+v", tank)
	}
	if old := data.Pools[2]; old.SizeB != nil || old.UsedB != nil {
		t.Fatalf("a pool without numbers got some: %+v", old)
	}
	if md0 := data.Pools[3]; *md0.SizeB != 976630464*1024 || md0.Health != "active [UU]" {
		t.Fatalf("md0: %+v", md0)
	}
}

func TestDisksWithoutAnything(t *testing.T) {
	d := &Disks{find: func(string) string { return "" }, mdstat: filepath.Join(t.TempDir(), "none")}
	if _, err := d.Collect(context.Background()); err == nil || !strings.Contains(err.Error(), "smartctl isn't installed") {
		t.Fatalf("no smartctl, no pools: %v", err)
	}
}

// Left to Colony, a host with nothing to read says so without an error.
func TestDisksAutoWithoutAnything(t *testing.T) {
	d := &Disks{Auto: true, find: func(string) string { return "" }, mdstat: filepath.Join(t.TempDir(), "none")}
	got, err := d.Collect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if data := got.(DisksData); data.Smartctl || len(data.Drives) != 0 || len(data.Pools) != 0 {
		t.Fatalf("data = %+v", data)
	}
}

func TestDisksNeeds(t *testing.T) {
	if got := disksNeeds(func(string) string { return "/usr/sbin/smartctl" }); got != "" {
		t.Fatalf("nothing is missing, got %q", got)
	}
	if got := disksNeeds(func(string) string { return "" }); !strings.HasPrefix(got, "smartctl isn't installed") {
		t.Fatalf("smartctl is missing, got %q", got)
	}
	if got := smartctlMissing("linux"); !strings.Contains(got, "apt install smartmontools") {
		t.Fatalf("no install command on Linux: %q", got)
	}
	if got := smartctlMissing("windows"); got != "smartctl isn't installed (smartmontools 7 or later)" {
		t.Fatalf("Windows: %q", got)
	}
}

func TestDisksPoolsWithoutSmartctl(t *testing.T) {
	fr := &fakeRun{}
	d := &Disks{run: fr.run, mdstat: filepath.Join(t.TempDir(), "none"), find: func(n string) string {
		if n == "zpool" {
			return "/sbin/zpool"
		}
		return ""
	}}
	got, err := d.Collect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	data := got.(DisksData)
	if data.Smartctl || len(data.Drives) != 0 || len(data.Pools) != 3 {
		t.Fatalf("%+v", data)
	}
}

func TestDisksUnreadableDrive(t *testing.T) {
	run := func(_ context.Context, _ string, args ...string) ([]byte, int, error) {
		switch args[len(args)-1] {
		case "-j":
			return []byte(`{"devices":[{"name":"/dev/sda","type":"sat"},{"name":"/dev/sdb","type":"sat"},{"name":"/dev/sdc","type":"sat"}]}`), 0, nil
		case "/dev/sda":
			return []byte(`{"smartctl":{"messages":[{"string":"Smartctl open device: /dev/sda failed: Permission denied","severity":"error"}],"exit_status":2}}`), 2, nil
		case "/dev/sdb":
			return []byte("smartctl 6.6: unknown option -j"), 1, nil
		}
		return nil, -1, errors.New("smartctl took too long")
	}
	d := &Disks{run: run, find: func(n string) string {
		if n == "smartctl" {
			return "/usr/sbin/smartctl"
		}
		return ""
	}, mdstat: filepath.Join(t.TempDir(), "none")}
	got, err := d.Collect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	drives := got.(DisksData).Drives
	if len(drives) != 3 ||
		!strings.Contains(drives[0].Error, "Permission denied") ||
		drives[1].Error != "smartctl gave no JSON for this drive" ||
		drives[2].Error != "smartctl took too long" {
		t.Fatalf("%+v", drives)
	}
}

func TestDisksOldSmartctl(t *testing.T) {
	run := func(context.Context, string, ...string) ([]byte, int, error) {
		return []byte("/dev/sda -d scsi # /dev/sda, SCSI device\n"), 0, nil
	}
	d := &Disks{run: run, find: func(n string) string {
		if n == "smartctl" {
			return "/usr/sbin/smartctl"
		}
		return ""
	}, mdstat: filepath.Join(t.TempDir(), "none")}
	if _, err := d.Collect(context.Background()); err == nil || !strings.Contains(err.Error(), "smartmontools 7") {
		t.Fatalf("an old smartctl: %v", err)
	}
}

// The real path: a program on disk, its output and its exit status (smartctl's is a set of
// flags about the drive, not a failure).
func TestDisksRunsThePrograms(t *testing.T) {
	if _, err := os.Stat("/bin/sh"); err != nil {
		t.Skip("needs /bin/sh")
	}
	dir := t.TempDir()
	script := filepath.Join(dir, "smartctl")
	body := `#!/bin/sh
case "$*" in
  "--scan -j") echo '{"devices":[{"name":"/dev/sda","type":"sat"},{"name":"/dev/sdb","type":"sat"}]}' ;;
  *"/dev/sda") echo '{"device":{"protocol":"ATA"},"rotation_rate":7200,"smart_status":{"passed":false},"temperature":{"current":50}}'; exit 8 ;;
  *"/dev/sdb") exit 255 ;;
esac
`
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	d := &Disks{mdstat: filepath.Join(dir, "none"), find: func(n string) string {
		if n == "smartctl" {
			return script
		}
		return ""
	}}
	got, err := d.Collect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	drives := got.(DisksData).Drives
	if len(drives) != 2 || drives[0].Kind != "hdd" || drives[0].Passed == nil || *drives[0].Passed ||
		*drives[0].TempC != 50 || drives[0].Error != "" || !drives[1].Standby {
		t.Fatalf("%+v", drives)
	}
}
