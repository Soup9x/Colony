package collectors

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// Disks reads the health of this host's drives and storage pools: SMART through smartctl
// (smartmontools 7 or later, which prints JSON), ZFS pools through `zpool list`, and Linux
// software RAID from /proc/mdstat. It only reads: it never starts a self-test, changes a
// drive setting or touches a pool, and it doesn't wake a drive that is spun down. The two
// programs are run with fixed arguments; nothing from Colony reaches a command line. It is
// on while the Disks module is installed, unless the host refuses it (colony-agent settings
// --disks off).
type Disks struct {
	// Auto: nobody turned it on on this host, so having nothing to read isn't an error.
	Auto bool
	// Timeout for each program run (default 15 s).
	Timeout time.Duration
	// run and find replace the real programs, and mdstat the real file, in tests.
	run    func(ctx context.Context, bin string, args ...string) (out []byte, exit int, err error)
	find   func(name string) string
	mdstat string
}

// Drive is one drive as smartctl sees it. A value the drive doesn't report is left out.
type Drive struct {
	// Name is the device (/dev/sda, /dev/nvme0); Type is smartctl's device type (sat, nvme…).
	Name string `json:"name"`
	Type string `json:"type,omitempty"`
	// Kind is hdd, ssd, nvme or unknown.
	Kind     string   `json:"kind"`
	Model    string   `json:"model,omitempty"`
	Serial   string   `json:"serial,omitempty"`
	Firmware string   `json:"firmware,omitempty"`
	SizeB    *float64 `json:"sizeBytes,omitempty"`
	// Standby: the drive is spun down, so it wasn't asked (that would wake it).
	Standby bool `json:"standby,omitempty"`
	// Passed is the drive's own overall SMART verdict.
	Passed       *bool    `json:"passed,omitempty"`
	TempC        *float64 `json:"tempC,omitempty"`
	PowerOnHours *float64 `json:"powerOnHours,omitempty"`
	// Reallocated, Pending and Uncorrectable are sector counts (ATA 5, 197, 198; SCSI grown
	// defects count as reallocated). MediaErrors is NVMe's.
	Reallocated   *float64 `json:"reallocated,omitempty"`
	Pending       *float64 `json:"pending,omitempty"`
	Uncorrectable *float64 `json:"uncorrectable,omitempty"`
	MediaErrors   *float64 `json:"mediaErrors,omitempty"`
	// CriticalWarning is NVMe's warning bits (0 = none).
	CriticalWarning *float64 `json:"criticalWarning,omitempty"`
	// WearPct is how much of an SSD's rated life is used (NVMe: as reported; SATA: from the
	// vendor's life-left attribute, when there is one).
	WearPct *float64 `json:"wearPct,omitempty"`
	// SparePct is NVMe's spare capacity left, SpareMinPct the level it warns at.
	SparePct    *float64 `json:"sparePct,omitempty"`
	SpareMinPct *float64 `json:"spareMinPct,omitempty"`
	// Error: why the drive couldn't be read.
	Error string `json:"error,omitempty"`
}

// Pool is a ZFS pool or a Linux software RAID array.
type Pool struct {
	Name string `json:"name"`
	// Kind is zfs or md; Level is the RAID level of an md array (raid1…).
	Kind  string `json:"kind"`
	Level string `json:"level,omitempty"`
	// State is online, degraded (a member is missing), rebuilding, or faulted.
	State string `json:"state"`
	// Health is what the system itself calls it (ZFS: ONLINE, DEGRADED…; md: active [U_]).
	Health string   `json:"health,omitempty"`
	SizeB  *float64 `json:"sizeBytes,omitempty"`
	UsedB  *float64 `json:"usedBytes,omitempty"`
	// Devices is how many members an md array should have, Active how many it has.
	Devices *int `json:"devices,omitempty"`
	Active  *int `json:"active,omitempty"`
	// ProgressPct of a rebuild or resync under way.
	ProgressPct *float64 `json:"progressPct,omitempty"`
}

// DisksData is one reading.
type DisksData struct {
	Drives []Drive `json:"drives"`
	Pools  []Pool  `json:"pools"`
	// Smartctl: smartctl was found. Without it there are no drives, only pools.
	Smartctl bool `json:"smartctl"`
}

func (d *Disks) Name() string { return "disks" }
func (d *Disks) Version() int { return 1 }

const (
	maxDrives    = 64
	maxPools     = 64
	maxDiskOut   = 4 << 20
	maxDiskField = 200
	// The exit status smartctl is told to use for a drive that is spun down.
	standbyExit = 255
)

// What smartctl's scan may name: a device path and a device type, neither of which can be
// read as an option.
var (
	driveName = regexp.MustCompile(`^/dev/[A-Za-z0-9][A-Za-z0-9/_.:\-]{0,60}$`)
	driveType = regexp.MustCompile(`^[a-z0-9][a-z0-9,+_\[\]\-]{0,40}$`)
	poolName  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:\-]{0,100}$`)
)

func (d *Disks) Collect(ctx context.Context) (any, error) {
	find := d.find
	if find == nil {
		find = findProgram
	}
	data := DisksData{Drives: []Drive{}, Pools: []Pool{}}
	var problems []string

	smartctl := find("smartctl")
	if smartctl != "" {
		data.Smartctl = true
		drives, err := d.readDrives(ctx, smartctl)
		if err != nil {
			problems = append(problems, "smartctl: "+err.Error())
		}
		data.Drives = append(data.Drives, drives...)
	} else {
		problems = append(problems, smartctlMissing(runtime.GOOS))
	}

	if zpool := find("zpool"); zpool != "" {
		pools, err := d.readZpools(ctx, zpool)
		if err != nil {
			problems = append(problems, "zpool: "+err.Error())
		}
		data.Pools = append(data.Pools, pools...)
	}
	mdstat := d.mdstat
	if mdstat == "" && runtime.GOOS == "linux" {
		mdstat = "/proc/mdstat"
	}
	if mdstat != "" {
		if raw, err := os.ReadFile(mdstat); err == nil {
			data.Pools = append(data.Pools, parseMdstat(string(raw))...)
		}
	}
	if len(data.Pools) > maxPools {
		data.Pools = data.Pools[:maxPools]
	}
	// Nobody asked for this host in particular: having nothing to read isn't a failure.
	if d.Auto && !data.Smartctl && len(data.Pools) == 0 && len(problems) == 1 {
		return data, nil
	}
	if len(data.Drives) == 0 && len(data.Pools) == 0 && len(problems) > 0 {
		return nil, errors.New(strings.Join(problems, "; "))
	}
	return data, nil
}

// smartctlMissing says that smartctl isn't there and, where there is one usual way, how to
// install it.
func smartctlMissing(goos string) string {
	how := ""
	switch goos {
	case "linux":
		how = "; on Debian, Ubuntu or Proxmox: sudo apt install smartmontools"
	case "freebsd":
		how = "; pkg install smartmontools"
	}
	return "smartctl isn't installed (smartmontools 7 or later" + how + ")"
}

// DisksNeeds says what this host still lacks for the disks collector to read its drives, or
// nothing if it has it all. It only looks for the program; it doesn't run it.
func DisksNeeds() string { return disksNeeds(findProgram) }

func disksNeeds(find func(string) string) string {
	if find("smartctl") != "" {
		return ""
	}
	return smartctlMissing(runtime.GOOS)
}

// findProgram looks in the usual system folders before PATH: the agent runs as a service,
// whose PATH often has no sbin.
func findProgram(name string) string {
	dirs := []string{"/usr/sbin", "/sbin", "/usr/local/sbin", "/usr/bin", "/bin", "/usr/local/bin"}
	if runtime.GOOS == "windows" {
		name += ".exe"
		dirs = nil
		for _, env := range []string{"ProgramFiles", "ProgramW6432"} {
			if p := os.Getenv(env); p != "" {
				dirs = append(dirs, filepath.Join(p, "smartmontools", "bin"))
			}
		}
	}
	for _, dir := range dirs {
		p := filepath.Join(dir, name)
		if st, err := os.Stat(p); err == nil && st.Mode().IsRegular() {
			return p
		}
	}
	if p, err := exec.LookPath(name); err == nil && filepath.IsAbs(p) {
		return p
	}
	return ""
}

// limited keeps the first max bytes of a program's output and drops the rest.
type limited struct {
	buf bytes.Buffer
	max int
}

func (l *limited) Write(p []byte) (int, error) {
	if room := l.max - l.buf.Len(); room > 0 {
		if len(p) > room {
			l.buf.Write(p[:room])
		} else {
			l.buf.Write(p)
		}
	}
	return len(p), nil
}

func (d *Disks) exec(ctx context.Context, bin string, args ...string) ([]byte, int, error) {
	timeout := d.Timeout
	if timeout <= 0 {
		timeout = 15 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if d.run != nil {
		return d.run(ctx, bin, args...)
	}
	cmd := exec.CommandContext(ctx, bin, args...)
	out := &limited{max: maxDiskOut}
	cmd.Stdout = out
	cmd.Stdin = nil
	err := cmd.Run()
	var exit *exec.ExitError
	switch {
	case err == nil:
		return out.buf.Bytes(), 0, nil
	case ctx.Err() != nil:
		return nil, -1, fmt.Errorf("%s took too long", filepath.Base(bin))
	case errors.As(err, &exit):
		// smartctl's exit status is a set of flags about the drive, not a failure to run.
		return out.buf.Bytes(), exit.ExitCode(), nil
	}
	return nil, -1, err
}

// ---- smartctl --------------------------------------------------------------------------

type smartScan struct {
	Devices []struct {
		Name string `json:"name"`
		Type string `json:"type"`
	} `json:"devices"`
}

type smartInfo struct {
	Smartctl struct {
		Messages []struct {
			String   string `json:"string"`
			Severity string `json:"severity"`
		} `json:"messages"`
	} `json:"smartctl"`
	Device struct {
		Protocol string `json:"protocol"`
	} `json:"device"`
	ModelName       string `json:"model_name"`
	ScsiModelName   string `json:"scsi_model_name"`
	SerialNumber    string `json:"serial_number"`
	FirmwareVersion string `json:"firmware_version"`
	UserCapacity    *struct {
		Bytes *float64 `json:"bytes"`
	} `json:"user_capacity"`
	RotationRate *float64 `json:"rotation_rate"`
	SmartStatus  *struct {
		Passed *bool `json:"passed"`
	} `json:"smart_status"`
	Temperature *struct {
		Current *float64 `json:"current"`
	} `json:"temperature"`
	PowerOnTime *struct {
		Hours *float64 `json:"hours"`
	} `json:"power_on_time"`
	ATA *struct {
		Table []struct {
			ID    int      `json:"id"`
			Value *float64 `json:"value"`
			Raw   struct {
				Value *float64 `json:"value"`
			} `json:"raw"`
		} `json:"table"`
	} `json:"ata_smart_attributes"`
	NVMe *struct {
		CriticalWarning *float64 `json:"critical_warning"`
		AvailableSpare  *float64 `json:"available_spare"`
		SpareThreshold  *float64 `json:"available_spare_threshold"`
		PercentageUsed  *float64 `json:"percentage_used"`
		MediaErrors     *float64 `json:"media_errors"`
	} `json:"nvme_smart_health_information_log"`
	ScsiGrownDefects *float64 `json:"scsi_grown_defect_list"`
}

// ATA attributes whose normalised value is the percentage of an SSD's life that is left,
// in the order they are trusted: SSD_Life_Left, Media_Wearout_Indicator,
// Wear_Leveling_Count, Percent_Lifetime_Remain, Remaining_Lifetime_Perc.
var lifeLeftAttrs = []int{231, 233, 177, 202, 169}

func (d *Disks) readDrives(ctx context.Context, smartctl string) ([]Drive, error) {
	out, _, err := d.exec(ctx, smartctl, "--scan", "-j")
	if err != nil {
		return nil, err
	}
	var scan smartScan
	if err := json.Unmarshal(out, &scan); err != nil {
		return nil, errors.New("no JSON from smartctl --scan (smartmontools 7 or later is needed)")
	}
	drives := []Drive{}
	seen := map[string]bool{}
	for _, dev := range scan.Devices {
		if len(drives) == maxDrives {
			break
		}
		if !driveName.MatchString(dev.Name) || (dev.Type != "" && !driveType.MatchString(dev.Type)) {
			continue
		}
		key := dev.Name + " " + dev.Type
		if seen[key] {
			continue
		}
		seen[key] = true
		drives = append(drives, d.readDrive(ctx, smartctl, dev.Name, dev.Type))
	}
	return drives, nil
}

func (d *Disks) readDrive(ctx context.Context, smartctl, name, typ string) Drive {
	drive := Drive{Name: name, Type: typ, Kind: "unknown"}
	// -n standby: a drive that is spun down is left alone and reported as such.
	args := []string{"-j", "-n", "standby," + strconv.Itoa(standbyExit), "-i", "-H", "-A"}
	if typ != "" {
		args = append(args, "-d", typ)
	}
	out, exit, err := d.exec(ctx, smartctl, append(args, name)...)
	if err != nil {
		drive.Error = clip(err.Error())
		return drive
	}
	if exit == standbyExit {
		drive.Standby = true
		return drive
	}
	var info smartInfo
	if err := json.Unmarshal(out, &info); err != nil {
		drive.Error = "smartctl gave no JSON for this drive"
		return drive
	}
	fillDrive(&drive, info)
	// Bit 0: the command line; bit 1: the drive couldn't be opened or identified.
	if exit&3 != 0 && drive.Passed == nil && drive.TempC == nil {
		drive.Error = "smartctl couldn't read this drive"
		for _, m := range info.Smartctl.Messages {
			if m.Severity == "error" && m.String != "" {
				drive.Error = clip(m.String)
				break
			}
		}
	}
	return drive
}

func fillDrive(drive *Drive, info smartInfo) {
	drive.Model = clip(info.ModelName)
	if drive.Model == "" {
		drive.Model = clip(info.ScsiModelName)
	}
	drive.Serial = clip(info.SerialNumber)
	drive.Firmware = clip(info.FirmwareVersion)
	if info.UserCapacity != nil {
		drive.SizeB = info.UserCapacity.Bytes
	}
	switch {
	case strings.EqualFold(info.Device.Protocol, "NVMe"):
		drive.Kind = "nvme"
	case info.RotationRate != nil && *info.RotationRate == 0:
		drive.Kind = "ssd"
	case info.RotationRate != nil && *info.RotationRate > 0:
		drive.Kind = "hdd"
	}
	if info.SmartStatus != nil {
		drive.Passed = info.SmartStatus.Passed
	}
	if info.Temperature != nil {
		drive.TempC = info.Temperature.Current
	}
	if info.PowerOnTime != nil {
		drive.PowerOnHours = info.PowerOnTime.Hours
	}
	if info.ATA != nil {
		life := map[int]float64{}
		for _, a := range info.ATA.Table {
			switch a.ID {
			case 5:
				drive.Reallocated = a.Raw.Value
			case 197:
				drive.Pending = a.Raw.Value
			case 198:
				drive.Uncorrectable = a.Raw.Value
			}
			if a.Value != nil {
				life[a.ID] = *a.Value
			}
		}
		if drive.Kind == "ssd" {
			for _, id := range lifeLeftAttrs {
				if left, ok := life[id]; ok && left >= 0 && left <= 100 {
					used := 100 - left
					drive.WearPct = &used
					break
				}
			}
		}
	}
	if n := info.NVMe; n != nil {
		drive.CriticalWarning = n.CriticalWarning
		drive.WearPct = n.PercentageUsed
		drive.SparePct = n.AvailableSpare
		drive.SpareMinPct = n.SpareThreshold
		drive.MediaErrors = n.MediaErrors
	}
	if info.ScsiGrownDefects != nil && drive.Reallocated == nil {
		drive.Reallocated = info.ScsiGrownDefects
	}
}

func clip(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > maxDiskField {
		s = s[:maxDiskField]
	}
	return s
}

// ---- ZFS -------------------------------------------------------------------------------

func (d *Disks) readZpools(ctx context.Context, zpool string) ([]Pool, error) {
	// -H: no header, tab-separated; -p: exact numbers.
	out, exit, err := d.exec(ctx, zpool, "list", "-H", "-p", "-o", "name,health,size,allocated")
	if err != nil {
		return nil, err
	}
	if exit != 0 {
		return nil, fmt.Errorf("zpool list failed (exit %d)", exit)
	}
	return parseZpoolList(string(out)), nil
}

func parseZpoolList(out string) []Pool {
	pools := []Pool{}
	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() && len(pools) < maxPools {
		f := strings.Split(sc.Text(), "\t")
		if len(f) < 2 || !poolName.MatchString(f[0]) {
			continue
		}
		p := Pool{Name: f[0], Kind: "zfs", Health: clip(f[1])}
		switch strings.ToUpper(p.Health) {
		case "ONLINE":
			p.State = "online"
		case "DEGRADED":
			p.State = "degraded"
		default: // FAULTED, OFFLINE, UNAVAIL, REMOVED, SUSPENDED
			p.State = "faulted"
		}
		if len(f) > 2 {
			p.SizeB = sizeOf(f[2])
		}
		if len(f) > 3 {
			p.UsedB = sizeOf(f[3])
		}
		pools = append(pools, p)
	}
	return pools
}

func sizeOf(s string) *float64 {
	v, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	if err != nil || v < 0 {
		return nil
	}
	return &v
}

// ---- Linux software RAID ---------------------------------------------------------------

var (
	mdArray    = regexp.MustCompile(`^(md[A-Za-z0-9_.\-]{1,60}) : (active|inactive)(?: \([a-z\-]+\))?(?: (linear|multipath|faulty|raid[0-9]+|container))?`)
	mdBlocks   = regexp.MustCompile(`^\s+(\d+) blocks`)
	mdMembers  = regexp.MustCompile(`\[(\d+)/(\d+)\] \[([U_]+)\]`)
	mdProgress = regexp.MustCompile(`(recovery|resync|reshape|check)\s*=\s*([0-9.]+)%`)
)

// parseMdstat reads /proc/mdstat: one block of lines per array.
func parseMdstat(text string) []Pool {
	pools := []Pool{}
	var cur *Pool
	done := func() {
		if cur != nil && len(pools) < maxPools {
			pools = append(pools, *cur)
		}
		cur = nil
	}
	for _, line := range strings.Split(text, "\n") {
		if m := mdArray.FindStringSubmatch(line); m != nil {
			done()
			cur = &Pool{Name: m[1], Kind: "md", Level: m[3], State: "online", Health: m[2]}
			if m[2] == "inactive" {
				cur.State = "faulted"
			}
			continue
		}
		if cur == nil {
			continue
		}
		if strings.TrimSpace(line) == "" {
			done()
			continue
		}
		if m := mdBlocks.FindStringSubmatch(line); m != nil {
			if blocks, err := strconv.ParseFloat(m[1], 64); err == nil {
				size := blocks * 1024
				cur.SizeB = &size
			}
		}
		if m := mdMembers.FindStringSubmatch(line); m != nil {
			total, _ := strconv.Atoi(m[1])
			active, _ := strconv.Atoi(m[2])
			cur.Devices, cur.Active = &total, &active
			cur.Health = clip(cur.Health + " [" + m[3] + "]")
			if active < total && cur.State == "online" {
				cur.State = "degraded"
			}
		}
		if m := mdProgress.FindStringSubmatch(line); m != nil {
			if pct, err := strconv.ParseFloat(m[2], 64); err == nil {
				cur.ProgressPct = &pct
			}
			// A check is a routine scrub; the others are putting the array back together.
			if m[1] != "check" && cur.State != "faulted" {
				cur.State = "rebuilding"
			}
		}
	}
	done()
	return pools
}
