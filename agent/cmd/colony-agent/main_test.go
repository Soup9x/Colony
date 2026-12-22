package main

import (
	"testing"

	"github.com/soup9x/colony/agent/internal/collectors"
	"github.com/soup9x/colony/agent/internal/config"
	"github.com/soup9x/colony/agent/internal/protocol"
)

func TestVersionSet(t *testing.T) {
	if version == "" {
		t.Fatal("version must not be empty")
	}
}

func TestServiceDependencies(t *testing.T) {
	for platform, want := range map[string][]string{
		"linux-systemd":   {"Wants=network-online.target", "After=network-online.target"},
		"linux-openrc":    {"need net"},
		"windows-service": nil, // systemd lines here made Windows refuse to start the service
		"freebsd":         nil,
		"unix-systemv":    nil,
	} {
		got := serviceDependencies(platform)
		if len(got) != len(want) {
			t.Fatalf("%s: got %q, want %q", platform, got, want)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("%s: got %q, want %q", platform, got, want)
			}
		}
	}
}

func TestHostSays(t *testing.T) {
	off, on := false, true
	for _, c := range []struct {
		env  string
		set  *bool
		want protocol.OptInCollector
		has  bool
	}{
		{"", nil, protocol.OptInCollector{Name: "speedtest", Version: 1}, true},
		{"", &on, protocol.OptInCollector{Name: "speedtest", On: true}, true},
		{"", &off, protocol.OptInCollector{Name: "speedtest", Locked: true}, false},
		{"1", nil, protocol.OptInCollector{Name: "speedtest", On: true}, true},
		{"0", nil, protocol.OptInCollector{Name: "speedtest", Locked: true}, false},
	} {
		t.Setenv(envSpeedtest, c.env)
		p := config.PolicyOf(envOr(envSpeedtest, c.set), false)
		if got := hostSays(&collectors.Speedtest{}, p); got != c.want {
			t.Errorf("env %q: got %+v, want %+v", c.env, got, c.want)
		}
		has := false
		for _, col := range agentCollectors(false, p, config.Refused, config.Refused) {
			has = has || col.Name() == "speedtest"
		}
		if has != c.has {
			t.Errorf("env %q: the agent can run it: %v, want %v", c.env, has, c.has)
		}
	}
}
