package collectors

import (
	"encoding/binary"
	"reflect"
	"testing"
)

const GiB = 1 << 30

func TestGroupDisks(t *testing.T) {
	got := groupDisks([]fsEntry{
		{device: "/dev/sda1", mount: "/", fs: "ext4", total: 100 * GiB, free: 60 * GiB},
		{device: "/dev/sda1", mount: "/var/lib/x", fs: "ext4", total: 100 * GiB, free: 60 * GiB}, // bind mount
		{device: "rpool/ROOT/pve-1", mount: "/rpool-root", fs: "zfs", total: 410 * GiB, free: 400 * GiB},
		{device: "rpool/data", mount: "/rpool/data", fs: "zfs", total: 430 * GiB, free: 400 * GiB},
		{device: "rpool/data/subvol-100-disk-0", mount: "/rpool/data/subvol-100-disk-0", fs: "zfs", total: 405 * GiB, free: 400 * GiB},
		{device: "tank/media", mount: "/tank/media", fs: "zfs", total: 2000 * GiB, free: 500 * GiB},
		{device: "/dev/sdb1", mount: "/empty", fs: "ext4", total: 0},
	})
	want := []SystemDisk{
		{Mount: "/", Total: 100 * GiB, Used: 40 * GiB},
		{Mount: "rpool", Total: 445 * GiB, Used: 45 * GiB}, // 10 + 30 + 5 used, 400 free
		{Mount: "tank", Total: 2000 * GiB, Used: 1500 * GiB},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}

func TestVirtualIf(t *testing.T) {
	for name, want := range map[string]bool{
		"lo": true, "lo0": true, "lo1": true, "local0": false,
		"em0": false, "igb1": false, "eth0": false, "bridge0": true, "epair3b": true, "vlan10": true,
	} {
		if got := virtualIf(name, bsdVirtualIf); got != want {
			t.Errorf("virtualIf(%q) = %v, want %v", name, got, want)
		}
	}
}

func TestParseIfmibdata(t *testing.T) {
	b := make([]byte, 56+152)
	copy(b, "em0")
	binary.LittleEndian.PutUint16(b[56+6:], 152)
	binary.LittleEndian.PutUint64(b[56+64:], 123456)
	binary.LittleEndian.PutUint64(b[56+72:], 789)
	name, rx, tx, ok := parseIfmibdata(b)
	if !ok || name != "em0" || rx != 123456 || tx != 789 {
		t.Fatalf("got %q %d %d %v", name, rx, tx, ok)
	}
	// Another layout (an older FreeBSD): not trusted.
	binary.LittleEndian.PutUint16(b[56+6:], 128)
	if _, _, _, ok := parseIfmibdata(b); ok {
		t.Fatal("accepted an if_data of the wrong size")
	}
	if _, _, _, ok := parseIfmibdata(b[:100]); ok {
		t.Fatal("accepted a short buffer")
	}
}

func TestParseBSDLoadavg(t *testing.T) {
	b := make([]byte, 24) // 64-bit: 3 × uint32, padding, int64 fscale
	for i, v := range []uint32{1024, 2048, 512} {
		binary.LittleEndian.PutUint32(b[i*4:], v)
	}
	binary.LittleEndian.PutUint64(b[16:], 2048)
	if got := parseBSDLoadavg(b); got == nil || *got != [3]float64{0.5, 1, 0.25} {
		t.Fatalf("64-bit: got %v", got)
	}
	b32 := make([]byte, 16)
	copy(b32, b[:12])
	binary.LittleEndian.PutUint32(b32[12:], 1024)
	if got := parseBSDLoadavg(b32); got == nil || *got != [3]float64{1, 2, 0.5} {
		t.Fatalf("32-bit: got %v", got)
	}
	if parseBSDLoadavg(b[:8]) != nil {
		t.Fatal("accepted a short buffer")
	}
}
