package dc

import (
	"strings"
	"testing"
)

func TestSambaIsDC(t *testing.T) {
	for conf, want := range map[string]bool{
		"[global]\n\tserver role = active directory domain controller\n": true,
		"[global]\n  Server  Role=DC\n":                                  true,
		"[global]\nserver role = classic primary domain controller\n":    true,
		"server role = classic backup domain controller\n":               true,
		"[global]\nserver role = member server\n":                        false,
		"[global]\nserver role = standalone server\n":                    false,
		"[global]\n# server role = active directory domain controller\n": false,
		"[global]\n; server role = dc\n":                                 false,
		"[share]\nserver role = active directory domain controller\n":    false,
		"[global]\nworkgroup = HOME\n[homes]\npath = /home\n":            false,
		"": false,
	} {
		if got := sambaIsDC(strings.NewReader(conf)); got != want {
			t.Errorf("%q: got %v", conf, got)
		}
	}
}

func TestForce(t *testing.T) {
	t.Setenv(EnvForce, "1")
	if ok, why := Detect(); !ok || why == "" {
		t.Fatal("forced detection not reported")
	}
}
