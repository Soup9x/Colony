// Command colony-agent is the Colony host agent. It connects outbound to Colony over a
// WebSocket, reports what its compiled-in collectors see, and never runs arbitrary commands.
//
//	colony-agent install --server https://host:8080 --token <one-time> [--fingerprint <sha256>] [--allow-actions] [--no-self-update]
//	colony-agent settings [--self-update on|off] [--actions on|off]
//	colony-agent uninstall [--purge]
//	colony-agent run                  # foreground, or under the service manager
//	colony-agent enroll ...           # save credentials only
//	colony-agent status | version
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/kardianos/service"

	"github.com/soup9x/colony/agent/internal/agent"
	"github.com/soup9x/colony/agent/internal/collectors"
	"github.com/soup9x/colony/agent/internal/config"
	"github.com/soup9x/colony/agent/internal/dc"
	"github.com/soup9x/colony/agent/internal/protocol"
	"github.com/soup9x/colony/agent/internal/transport"
	"github.com/soup9x/colony/agent/internal/update"
)

// version is set at build time (-ldflags "-X main.version=...").
var version = "0.0.0-dev"

// Environment for the Docker image (and unattended installs): enroll on first start.
const (
	envServer       = "COLONY_SERVER"
	envToken        = "COLONY_TOKEN"
	envFingerprint  = "COLONY_FINGERPRINT"
	envAllowActions = "COLONY_ALLOW_ACTIONS"
	envContainer    = "COLONY_AGENT_CONTAINER"
	// For the Docker image, where there is no `colony-agent settings`.
	envSpeedtest    = "COLONY_SPEEDTEST"
	envSpeedtestURL = "COLONY_SPEEDTEST_URL"
	envUPS          = "COLONY_UPS"
	envUPSNUT       = "COLONY_UPS_NUT"
	envUPSApcupsd   = "COLONY_UPS_APCUPSD"
	envDisks        = "COLONY_DISKS"
)

const usage = `colony-agent %s — reports this host to Colony.

Usage:
  colony-agent install --server URL --token TOKEN [--fingerprint SHA256] [--allow-actions] [--no-self-update]
      Enroll with Colony, install the agent as a system service and start it.
  colony-agent settings [--self-update on|off] [--actions on|off] [--speedtest on|off|auto] [--ups on|off|auto] [--disks on|off|auto]
      Show or change what Colony may do on this host. Colony can't change these.
      On a domain controller the first two are off unless set with this command.
      --speedtest is about measuring this host's internet connection (up to 350 MB a run),
      --ups about reading a UPS daemon (NUT or apcupsd), and --disks about reading drive
      health (smartctl) and storage pools (zpool, /proc/mdstat). auto, the default, leaves
      them to Colony: disks is read while the Disks module is installed, the speed test has
      a switch on the device's page, and this host reads the UPSes it was chosen for on the
      UPS page. off refuses it, whatever Colony asks. --ups on also reads every UPS of the
      daemon on this host. On a domain controller auto means off.
  colony-agent uninstall [--purge]
      Stop and remove the service. --purge also deletes the saved credentials.
  colony-agent run [--config PATH]
      Run in the foreground (the service runs this).
  colony-agent enroll --server URL --token TOKEN [--fingerprint SHA256] [--allow-actions] [--no-self-update]
      Enroll and save the credentials without installing a service.
  colony-agent status
  colony-agent version

Install commands with the right values are shown in Colony under Admin → Agents.
`

func main() {
	transport.UserAgent = "colony-agent/" + version
	if len(os.Args) < 2 {
		fmt.Fprintf(os.Stderr, usage, version)
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "version", "--version", "-v":
		fmt.Println(version)
	case "run":
		err = cmdRun(os.Args[2:])
	case "install":
		err = cmdInstall(os.Args[2:])
	case "uninstall":
		err = cmdUninstall(os.Args[2:])
	case "enroll":
		err = cmdEnroll(os.Args[2:])
	case "status":
		err = cmdStatus(os.Args[2:])
	case "settings":
		err = cmdSettings(os.Args[2:])
	case "help", "--help", "-h":
		fmt.Printf(usage, version)
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n\n", os.Args[1])
		fmt.Fprintf(os.Stderr, usage, version)
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "colony-agent:", err)
		os.Exit(1)
	}
}

type enrollFlags struct {
	server, token, fingerprint, configPath string
	allowActions, noSelfUpdate             bool
}

func parseEnroll(name string, args []string) (*enrollFlags, error) {
	f := &enrollFlags{}
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.StringVar(&f.server, "server", "", "Colony's address, e.g. https://192.168.1.5:8080")
	fs.StringVar(&f.token, "token", "", "one-time enrollment token from Colony")
	fs.StringVar(&f.fingerprint, "fingerprint", "", "SHA-256 of Colony's certificate (self-signed installs)")
	fs.BoolVar(&f.allowActions, "allow-actions", false, "let Colony run actions (like restarting a container) after you confirm them")
	fs.BoolVar(&f.noSelfUpdate, "no-self-update", false, "never let Colony update this agent; update it by running a new install command")
	fs.StringVar(&f.configPath, "config", config.DefaultPath(), "config file")
	if err := fs.Parse(args); err != nil {
		return nil, err
	}
	return f, nil
}

func enroll(f *enrollFlags) error {
	if f.server == "" || f.token == "" {
		return errors.New("--server and --token are required (copy the command from Colony → Admin → Agents)")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	// Already enrolled here (installing again to update or change options): Colony keeps
	// the same agent when the saved credential is still good.
	prev, _ := config.Load(f.configPath)
	cfg, err := agent.Enroll(ctx, f.server, f.fingerprint, f.token, version, f.allowActions, inContainer(), prev)
	if err != nil {
		return err
	}
	cfg.KeepCollectors(prev)
	if f.noSelfUpdate {
		off := false
		cfg.SelfUpdate = &off
	}
	if err := cfg.Save(f.configPath); err != nil {
		return fmt.Errorf("couldn't save %s: %w", f.configPath, err)
	}
	if prev != nil && prev.AgentID == cfg.AgentID {
		fmt.Printf("Colony kept this host's existing agent %s. Credentials saved in %s.\n", cfg.AgentID, f.configPath)
		return nil
	}
	fmt.Printf("Enrolled with %s as agent %s. Credentials saved in %s.\n", cfg.Server, cfg.AgentID, f.configPath)
	return nil
}

func cmdEnroll(args []string) error {
	f, err := parseEnroll("enroll", args)
	if err != nil {
		return err
	}
	return enroll(f)
}

func cmdInstall(args []string) error {
	f, err := parseEnroll("install", args)
	if err != nil {
		return err
	}
	if f.token != "" {
		if err := enroll(f); err != nil {
			// Rerunning the same command after a failed install: the first run already used
			// the code and saved a credential for this Colony. Keep that one.
			prev, lerr := config.Load(f.configPath)
			srv, serr := config.NormalizeServer(f.server)
			if !errors.Is(err, agent.ErrTokenRejected) || lerr != nil || serr != nil || prev.Server != srv {
				return err
			}
			fmt.Printf("This code was already used; keeping the saved enrollment as agent %s.\n", prev.AgentID)
		}
	} else if _, err := config.Load(f.configPath); err != nil {
		return err
	}
	s, err := newService(f.configPath, nil)
	if err != nil {
		return err
	}
	// Reinstalling (a new token, a moved binary) replaces the old service.
	if st, err := s.Status(); err == nil {
		if st == service.StatusRunning {
			_ = s.Stop()
		}
		_ = s.Uninstall()
	}
	if err := s.Install(); err != nil {
		return fmt.Errorf("couldn't install the service: %w", err)
	}
	if err := s.Start(); err != nil {
		return fmt.Errorf("installed, but couldn't start the service: %w", err)
	}
	fmt.Println("The Colony agent is installed and running. It should appear in Colony within a few seconds.")
	if isDC, why := dc.Detect(); isDC {
		fmt.Printf("This host is a domain controller (%s): self-update and actions are off.\n"+
			"To turn them on anyway, run on this host: colony-agent settings --self-update on --actions on\n", why)
	}
	return nil
}

func cmdUninstall(args []string) error {
	fs := flag.NewFlagSet("uninstall", flag.ContinueOnError)
	purge := fs.Bool("purge", false, "also delete the saved credentials")
	cfgPath := fs.String("config", config.DefaultPath(), "config file")
	if err := fs.Parse(args); err != nil {
		return err
	}
	s, err := newService(*cfgPath, nil)
	if err != nil {
		return err
	}
	_ = s.Stop()
	if err := s.Uninstall(); err != nil && !errors.Is(err, service.ErrNotInstalled) {
		return err
	}
	if *purge {
		_ = os.Remove(*cfgPath)
	}
	fmt.Println("The Colony agent service is removed. Revoke the agent in Colony if you won't reinstall it.")
	return nil
}

func cmdStatus(args []string) error {
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	cfgPath := fs.String("config", config.DefaultPath(), "config file")
	if err := fs.Parse(args); err != nil {
		return err
	}
	fmt.Println("version:", version)
	cfg, err := config.Load(*cfgPath)
	if err != nil {
		fmt.Println("enrolled: no (", err, ")")
	} else {
		fmt.Println("server:", cfg.Server)
		fmt.Println("agent id:", cfg.AgentID)
		fmt.Println("pinned certificate:", cfg.Fingerprint != "")
		printSettings(cfg)
	}
	s, err := newService(*cfgPath, nil)
	if err != nil {
		return err
	}
	st, err := s.Status()
	switch {
	case errors.Is(err, service.ErrNotInstalled):
		fmt.Println("service: not installed")
	case err != nil:
		fmt.Println("service:", err)
	case st == service.StatusRunning:
		fmt.Println("service: running")
	default:
		fmt.Println("service: stopped")
	}
	return nil
}

// program adapts the runner to the service manager.
type program struct {
	runner *agent.Runner
	cancel context.CancelFunc
	done   chan struct{}
}

func (p *program) Start(service.Service) error {
	ctx, cancel := context.WithCancel(context.Background())
	p.cancel, p.done = cancel, make(chan struct{})
	go func() {
		defer close(p.done)
		p.runner.Run(ctx)
	}()
	return nil
}

func (p *program) Stop(service.Service) error {
	p.cancel()
	select {
	case <-p.done:
	case <-time.After(5 * time.Second):
	}
	return nil
}

func cmdRun(args []string) error {
	fs := flag.NewFlagSet("run", flag.ContinueOnError)
	cfgPath := fs.String("config", config.DefaultPath(), "config file")
	if err := fs.Parse(args); err != nil {
		return err
	}
	container := inContainer()
	log, closeLog := newLogger(*cfgPath)
	defer closeLog()

	cfg, err := config.Load(*cfgPath)
	if errors.Is(err, config.ErrNotEnrolled) && os.Getenv(envToken) != "" {
		// Docker / unattended: enroll from the environment on first start.
		err = enroll(&enrollFlags{
			server:       os.Getenv(envServer),
			token:        os.Getenv(envToken),
			fingerprint:  os.Getenv(envFingerprint),
			allowActions: truthy(os.Getenv(envAllowActions)),
			configPath:   *cfgPath,
		})
		if err == nil {
			cfg, err = config.Load(*cfgPath)
		}
	}
	if err != nil {
		return err
	}

	// Older versions left the file readable by every user on Windows.
	if err := config.Restrict(*cfgPath); err != nil {
		log.Warn("couldn't limit who can read the config file", "path", *cfgPath, "err", err)
	}

	update.SetVersion(version)
	isDC, why := dc.Detect()
	selfUpdate, actions := cfg.Effective(isDC)
	cfg.AllowActions = actions // in memory only: the file keeps what was chosen
	var updater agent.Updater
	updatesOff := ""
	platform := "docker"
	if !container {
		platform = service.Platform()
		switch {
		case selfUpdate:
			updater = update.New(log)
		case isDC && !cfg.SetOnHost:
			updatesOff = "self-update is off on this domain controller (colony-agent settings --self-update on, on the host, turns it on)"
		default:
			updatesOff = "self-update is turned off on this host (colony-agent settings)"
		}
	}
	if isDC {
		log.Info("domain controller detected", "how", why, "selfUpdate", selfUpdate, "actions", actions)
	}
	speedtest := config.PolicyOf(envOr(envSpeedtest, cfg.Speedtest), isDC)
	ups := config.PolicyOf(envOr(envUPS, cfg.UPS), isDC)
	disks := config.PolicyOf(envOr(envDisks, cfg.Disks), isDC)
	optIn := []protocol.OptInCollector{
		hostSays(&collectors.Speedtest{}, speedtest),
		hostSays(&collectors.UPS{}, ups),
	}
	// The Docker agent has no smartctl and can't see the host's drives.
	if container && disks == config.Auto {
		disks = config.Refused
	} else {
		optIn = append(optIn, hostSays(&collectors.Disks{}, disks))
	}
	runner := &agent.Runner{
		Config:           cfg,
		Version:          version,
		Platform:         platform,
		Container:        container,
		Collectors:       agentCollectors(container, speedtest, ups, disks),
		OptIn:            optIn,
		Updater:          updater,
		UpdatesOff:       updatesOff,
		DomainController: isDC,
		Log:              log,
		// Exit non-zero so the service manager starts the new binary.
		Restart:     func() { log.Info("restarting into the new version"); os.Exit(3) },
		OnConnected: func() { update.Confirm(log) },
		// After a rollback, tell Colony which version failed so it isn't offered again at once.
		FailedUpdate:     update.Failed,
		FailedUpdateSent: update.ClearFailed,
	}
	if updater != nil {
		// A fresh update must reconnect within the grace period, or the old binary comes back.
		update.Watch(log, func() { os.Exit(3) })
	}
	s, err := newService(*cfgPath, &program{runner: runner})
	if err != nil {
		return err
	}
	log.Info("colony-agent starting", "version", version, "platform", platform, "server", cfg.Server)
	return s.Run()
}

func newService(cfgPath string, p service.Interface) (service.Service, error) {
	if p == nil {
		p = &program{}
	}
	abs, err := filepath.Abs(cfgPath)
	if err != nil {
		return nil, err
	}
	return service.New(p, &service.Config{
		Name:         "colony-agent",
		DisplayName:  "Colony Agent",
		Description:  "Reports this host to Colony (outbound connection only).",
		Arguments:    []string{"run", "--config", abs},
		Dependencies: serviceDependencies(service.Platform()),
		Option: service.KeyValue{
			"Restart":                "always",
			"SystemdScript":          systemdUnit,
			"OnFailure":              "restart",
			"OnFailureDelayDuration": "5s",
			"OnFailureResetPeriod":   60,
		},
	})
}

// serviceDependencies returns the start-order dependencies in each service manager's own
// syntax. kardianos/service passes them through verbatim: systemd lines on Windows become
// service dependencies that don't exist ("The dependency service does not exist"), and on
// OpenRC they'd end up in depend(). Windows needs none (the agent retries until the network
// is up); FreeBSD's rc.d template orders by its own REQUIRE line.
func serviceDependencies(platform string) []string {
	switch platform {
	case "linux-systemd":
		return []string{"Wants=network-online.target", "After=network-online.target"}
	case "linux-openrc":
		return []string{"need net"}
	default:
		return nil
	}
}

// systemdUnit is kardianos' default unit with a short restart delay (the default waits two
// minutes, which is too slow after a self-update).
const systemdUnit = `[Unit]
Description={{Description}}
ConditionFileIsExecutable={{Path | cmdEscape}}
{{range Dependencies}}{{.}}
{{end}}
[Service]
StartLimitInterval=60
StartLimitBurst=10
ExecStart={{Path | cmdEscape}}{{range Arguments}} {{. | cmd}}{{end}}
Restart=always
RestartSec=5
NoNewPrivileges=yes

[Install]
WantedBy=multi-user.target
`

func inContainer() bool { return truthy(os.Getenv(envContainer)) }

func truthy(s string) bool {
	switch s {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

// newLogger writes to stderr (journald, rc.d, docker logs). A Windows service has no
// console, so there the log also goes to agent.log next to the config (truncated past 5 MB).
func newLogger(cfgPath string) (*slog.Logger, func()) {
	var w io.Writer = os.Stderr
	closeFn := func() {}
	if isWindowsService() {
		p := filepath.Join(filepath.Dir(cfgPath), "agent.log")
		if st, err := os.Stat(p); err == nil && st.Size() > 5<<20 {
			_ = os.Truncate(p, 0)
		}
		_ = os.MkdirAll(filepath.Dir(p), 0o700)
		if f, err := os.OpenFile(p, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
			w = f
			closeFn = func() { _ = f.Close() }
		}
	}
	return slog.New(slog.NewTextHandler(w, &slog.HandlerOptions{Level: slog.LevelInfo})), closeFn
}

func onOff(b bool) string {
	if b {
		return "on"
	}
	return "off"
}

// choice describes a setting that can be left to Colony.
func choice(set *bool, isDC bool) string {
	switch {
	case set != nil && !*set:
		return "off (Colony can't turn it on)"
	case config.PolicyOf(set, isDC) == config.Auto:
		return "auto (Colony decides)"
	}
	return onOff(set != nil)
}

func printSettings(cfg *config.Config) {
	isDC, why := dc.Detect()
	selfUpdate, actions := cfg.Effective(isDC)
	if isDC {
		fmt.Printf("domain controller: yes (%s)\n", why)
	}
	fmt.Println("self-update:", onOff(selfUpdate))
	fmt.Println("actions:", onOff(actions))
	fmt.Println("speedtest:", choice(cfg.Speedtest, isDC))
	fmt.Println("ups:", choice(cfg.UPS, isDC))
	fmt.Println("disks:", choice(cfg.Disks, isDC))
	if isDC && !cfg.SetOnHost {
		fmt.Println("(off because this is a domain controller; colony-agent settings changes that)")
	}
}

// cmdSettings shows or changes this host's settings. They live only in the agent's config
// file on the host: Colony can see them but never change them.
func cmdSettings(args []string) error {
	fs := flag.NewFlagSet("settings", flag.ContinueOnError)
	cfgPath := fs.String("config", config.DefaultPath(), "config file")
	selfUpdate := fs.String("self-update", "", "on or off: let Colony update this agent (signed releases only)")
	actions := fs.String("actions", "", "on or off: let Colony run actions here after you confirm them")
	speedtest := fs.String("speedtest", "", "on, off (Colony can't turn it on) or auto: measure this host's internet connection for the Speed test module")
	ups := fs.String("ups", "", "on, off (Colony can't turn it on) or auto: read this host's UPS daemon (NUT or apcupsd) for the UPS module")
	disks := fs.String("disks", "", "on, off (Colony can't turn it on) or auto: read this host's drive health and storage pools for the Disks module")
	if err := fs.Parse(args); err != nil {
		return err
	}
	cfg, err := config.Load(*cfgPath)
	if err != nil {
		return err
	}
	if *selfUpdate == "" && *actions == "" && *speedtest == "" && *ups == "" && *disks == "" {
		printSettings(cfg)
		return nil
	}
	parse := func(name, v string) (*bool, error) {
		switch strings.ToLower(v) {
		case "":
			return nil, nil
		case "on", "true", "yes":
			b := true
			return &b, nil
		case "off", "false", "no":
			b := false
			return &b, nil
		}
		return nil, fmt.Errorf("--%s takes on or off, not %q", name, v)
	}
	su, err := parse("self-update", *selfUpdate)
	if err != nil {
		return err
	}
	ac, err := parse("actions", *actions)
	if err != nil {
		return err
	}
	// These can also go back to Colony's choice.
	leave := func(name, v string, to **bool) error {
		if strings.EqualFold(v, "auto") {
			*to = nil
			return nil
		}
		b, err := parse(name, v)
		if err != nil {
			return fmt.Errorf("--%s takes on, off or auto, not %q", name, v)
		}
		if b != nil {
			*to = b
		}
		return nil
	}
	if err := leave("speedtest", *speedtest, &cfg.Speedtest); err != nil {
		return err
	}
	if err := leave("ups", *ups, &cfg.UPS); err != nil {
		return err
	}
	if err := leave("disks", *disks, &cfg.Disks); err != nil {
		return err
	}
	if *disks != "" && cfg.Disks != nil && *cfg.Disks {
		// Said last, below the settings. The reading still goes on: pools don't need it, and
		// the agent finds smartctl by itself once it is installed.
		defer func() {
			if needs := collectors.DisksNeeds(); needs != "" {
				fmt.Printf("\nDrive health can't be read yet: %s.\nThe agent notices within a few minutes once it is installed.\n", needs)
			}
		}()
	}
	if su == nil && ac == nil {
		// Only collectors changed: self-update and actions stay as they were chosen.
		if err := cfg.Save(*cfgPath); err != nil {
			return fmt.Errorf("couldn't save %s: %w", *cfgPath, err)
		}
		return appliedSettings(cfg, *cfgPath)
	}
	// The values in force now become explicit, so they hold on a domain controller too.
	curSU, curAC := cfg.Effective(func() bool { d, _ := dc.Detect(); return d }())
	if su == nil {
		su = &curSU
	}
	if ac == nil {
		ac = &curAC
	}
	cfg.SelfUpdate, cfg.AllowActions, cfg.SetOnHost = su, *ac, true
	if err := cfg.Save(*cfgPath); err != nil {
		return fmt.Errorf("couldn't save %s: %w", *cfgPath, err)
	}
	return appliedSettings(cfg, *cfgPath)
}

// appliedSettings prints the saved settings and restarts the service so they apply (and
// Colony sees them) now.
func appliedSettings(cfg *config.Config, cfgPath string) error {
	printSettings(cfg)
	if s, err := newService(cfgPath, nil); err == nil {
		if st, err := s.Status(); err == nil && st == service.StatusRunning {
			if err := s.Restart(); err != nil {
				return fmt.Errorf("saved, but couldn't restart the service (restart it to apply): %w", err)
			}
			fmt.Println("The agent service was restarted to apply this.")
		}
	}
	return nil
}

// hostSays is what the hello tells Colony about a collector the host has a say in.
func hostSays(col collectors.Collector, p config.Policy) protocol.OptInCollector {
	o := protocol.OptInCollector{Name: col.Name(), On: p == config.Allowed, Locked: p == config.Refused}
	if p == config.Auto {
		o.Version = col.Version()
	}
	return o
}

// envOr is the Docker agent's variable (1 or 0) when it is set, else the saved setting.
func envOr(name string, saved *bool) *bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv(name)))
	on := truthy(v)
	if on || v == "0" || v == "false" || v == "no" || v == "off" {
		return &on
	}
	return saved
}

// agentCollectors are the collectors compiled into this build. Colony turns them on when an
// installed module needs them. Docker is left out on Windows (Docker Desktop's API is on a
// named pipe there).
func agentCollectors(container bool, speedtest, ups, disks config.Policy) []collectors.Collector {
	cs := []collectors.Collector{
		&collectors.Heartbeat{AgentVersion: version, Started: time.Now(), Container: container},
		&collectors.System{Container: container},
	}
	if runtime.GOOS != "windows" {
		cs = append(cs, &collectors.Docker{})
	}
	if speedtest != config.Refused {
		cs = append(cs, &collectors.Speedtest{BaseURL: os.Getenv(envSpeedtestURL)})
	}
	if ups != config.Refused {
		cs = append(cs, &collectors.UPS{
			Local:     ups == config.Allowed,
			NUT:       os.Getenv(envUPSNUT),
			Apcupsd:   os.Getenv(envUPSApcupsd),
			Container: container,
		})
	}
	if disks != config.Refused {
		cs = append(cs, &collectors.Disks{Auto: disks == config.Auto})
	}
	return cs
}
