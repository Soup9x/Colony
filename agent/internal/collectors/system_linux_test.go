package collectors

import (
	"strings"
	"testing"
)

const supportedOS = true

func TestParseProcStat(t *testing.T) {
	c := parseProcStat(strings.NewReader("cpu  100 5 50 800 20 3 2 0 7 0\ncpu0 1 2 3 4 5 6 7 8\n"))
	// total = 100+5+50+800+20+3+2+0 (guest is part of user); idle = 800+20.
	if !c.ok || c.total != 980 || c.busy != 160 {
		t.Fatalf("got %+v", c)
	}
}

func TestParseMeminfo(t *testing.T) {
	m, ok := parseMeminfo(strings.NewReader(`MemTotal:       16000000 kB
MemFree:         1000000 kB
MemAvailable:    6000000 kB
SwapTotal:       2000000 kB
SwapFree:        1500000 kB
`))
	if !ok || m.total != 16000000*1024 || m.used != 10000000*1024 ||
		m.swapTotal != 2000000*1024 || m.swapUsed != 500000*1024 {
		t.Fatalf("got %+v", m)
	}
}

func TestParseLoadavg(t *testing.T) {
	l := parseLoadavg("0.52 0.58 0.59 2/1234 5678\n")
	if l == nil || *l != [3]float64{0.52, 0.58, 0.59} {
		t.Fatalf("got %v", l)
	}
	if parseLoadavg("") != nil {
		t.Fatal("empty")
	}
}

func TestParseMountsKeepsRealDisks(t *testing.T) {
	ms := parseMounts(strings.NewReader(`/dev/sda2 / ext4 rw,relatime 0 0
proc /proc proc rw 0 0
tmpfs /run tmpfs rw 0 0
/dev/sdb1 /mnt/media\040disk xfs rw 0 0
/dev/loop3 /snap/core/1 squashfs ro 0 0
overlay /var/lib/docker/overlay2/x/merged overlay rw 0 0
/dev/sda2 /var/lib/docker/btrfs btrfs rw 0 0
//nas/share /mnt/nas cifs rw 0 0
`))
	var got []string
	for _, m := range ms {
		got = append(got, m.mount)
	}
	if strings.Join(got, "|") != "/|/mnt/media disk" {
		t.Fatalf("got %q", got)
	}
}

func TestParseNetDevSkipsVirtual(t *testing.T) {
	n := parseNetDev(strings.NewReader(`Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 9999 1 0 0 0 0 0 0 9999 1 0 0 0 0 0 0
  eth0: 1000 10 0 0 0 0 0 0 2000 20 0 0 0 0 0 0
docker0: 500 1 0 0 0 0 0 0 500 1 0 0 0 0 0 0
vethab12: 300 1 0 0 0 0 0 0 300 1 0 0 0 0 0 0
 wlan0: 50 1 0 0 0 0 0 0 70 1 0 0 0 0 0 0
`))
	if !n.ok || n.rx != 1050 || n.tx != 2070 {
		t.Fatalf("got %+v", n)
	}
}
