//go:build !linux && !freebsd && !windows

package collectors

func readCPU() cpuTimes             { return cpuTimes{} }
func readMem() (memInfo, bool)      { return memInfo{}, false }
func readLoad() *[3]float64         { return nil }
func readDisks(_ bool) []SystemDisk { return nil }
func readNet() netCounters          { return netCounters{} }
