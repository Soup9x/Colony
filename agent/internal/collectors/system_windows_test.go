package collectors

import (
	"encoding/binary"
	"testing"
)

const supportedOS = true

func ifRow(typ uint32, mac []byte, rx, tx uint32) []byte {
	r := make([]byte, ifRowSize)
	le := binary.LittleEndian
	le.PutUint32(r[ifRowType:], typ)
	le.PutUint32(r[ifRowPhysAddrLen:], uint32(len(mac)))
	copy(r[ifRowPhysAddr:], mac)
	le.PutUint32(r[ifRowInOctets:], rx)
	le.PutUint32(r[ifRowOutOctets:], tx)
	return r
}

// An adapter and a filter driver on it (same MAC, same counters) count once; loopback and
// interfaces without a MAC not at all; a wrapped 32-bit counter keeps counting up.
func TestParseIfTable(t *testing.T) {
	clear(ifWrap)
	nic := []byte{1, 2, 3, 4, 5, 6}
	table := func(rows ...[]byte) []byte {
		b := make([]byte, 4)
		binary.LittleEndian.PutUint32(b, uint32(len(rows)))
		for _, r := range rows {
			b = append(b, r...)
		}
		return b
	}
	n := parseIfTable(table(
		ifRow(6, nic, 4000, 1000),
		ifRow(6, nic, 4000, 1000), // filter driver
		ifRow(ifTypeLoopback, nil, 9, 9),
		ifRow(131, nil, 7, 7), // tunnel
		ifRow(71, []byte{9, 9, 9, 9, 9, 9}, 100, 50),
	))
	if !n.ok || n.rx != 4100 || n.tx != 1050 {
		t.Fatalf("got %+v", n)
	}
	n = parseIfTable(table(ifRow(6, nic, 10, 1500), ifRow(71, []byte{9, 9, 9, 9, 9, 9}, 100, 50)))
	if n.rx != 1<<32+10+100 || n.tx != 1500+50 {
		t.Fatalf("after a wrap: %+v", n)
	}
}
