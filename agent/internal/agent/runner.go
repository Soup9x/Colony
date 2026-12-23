// Package agent runs the connection to Colony: hello, config, collector samples, action
// requests and update offers, reconnecting with backoff.
package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/soup9x/colony/agent/internal/collectors"
	"github.com/soup9x/colony/agent/internal/config"
	"github.com/soup9x/colony/agent/internal/protocol"
	"github.com/soup9x/colony/agent/internal/transport"
	"github.com/soup9x/colony/agent/internal/update"
)

// Updater installs an offered build. Nil means this agent can't update itself (Docker).
type Updater interface {
	// Apply downloads, verifies and installs the offer, then returns; the caller exits so the
	// service manager restarts the new binary.
	Apply(ctx context.Context, client *http.Client, server string, offer protocol.UpdateOffer) error
}

// Runner keeps one agent connected.
type Runner struct {
	Config     *config.Config
	Version    string
	Platform   string
	Container  bool
	Collectors []collectors.Collector
	// OptIn: the collectors the host has a say in (for the hello). One that is left to Colony
	// (Version set) must be in Collectors too, so that it can run.
	OptIn   []protocol.OptInCollector
	Updater Updater
	// UpdatesOff says why self-update is turned off on this host (empty: on, though Docker
	// agents still have no Updater).
	UpdatesOff string
	// DomainController: the host is a domain controller (reported to Colony).
	DomainController bool
	Log              *slog.Logger
	// Restart is called after a successful update so the process can exit and be restarted.
	Restart func()
	// OnConnected runs after each successful hello (used to confirm a fresh update).
	OnConnected func()
	// FailedUpdate returns the version of a self-update that was rolled back and why, if
	// Colony hasn't been told yet. It goes in the hello; FailedUpdateSent runs once Colony
	// has answered that hello.
	FailedUpdate     func() (version, reason string, ok bool)
	FailedUpdateSent func()
}

// errRejected means Colony refused the credential (revoked or unknown agent).
var errRejected = errors.New("Colony rejected this agent's credential; it may have been revoked. Enroll it again")

const (
	minBackoff      = time.Second
	maxBackoff      = time.Minute
	rejectedBackoff = 5 * time.Minute
	writeTimeout    = 10 * time.Second
	pingEvery       = 30 * time.Second
	minInterval     = 5 * time.Second
)

// Run connects until ctx is done.
func (r *Runner) Run(ctx context.Context) {
	backoff := minBackoff
	for {
		started := time.Now()
		err := r.session(ctx)
		if ctx.Err() != nil {
			return
		}
		wait := backoff
		if errors.Is(err, errRejected) {
			wait = rejectedBackoff
		}
		if time.Since(started) > time.Minute {
			backoff = minBackoff
		} else {
			backoff = min(backoff*2, maxBackoff)
		}
		// Jitter so many agents don't reconnect in lockstep after a Colony restart.
		wait += time.Duration(rand.Int64N(int64(wait/4) + 1))
		r.Log.Warn("disconnected from Colony", "err", err, "retry_in", wait.Round(time.Second))
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

// ConnectURL is the agent WebSocket endpoint for a server base URL.
func ConnectURL(server string) string {
	return "wss://" + strings.TrimPrefix(server, "https://") + "/agent/connect"
}

func (r *Runner) session(ctx context.Context) error {
	client := transport.Client(r.Config.Fingerprint, 0)
	dialCtx, cancelDial := context.WithTimeout(ctx, 20*time.Second)
	defer cancelDial()
	hdr := http.Header{}
	hdr.Set("Authorization", "Bearer "+r.Config.AgentID+"."+r.Config.Credential)
	c, res, err := websocket.Dial(dialCtx, ConnectURL(r.Config.Server), &websocket.DialOptions{
		HTTPClient: client,
		HTTPHeader: hdr,
	})
	if err != nil {
		if res != nil && !errors.Is(err, transport.ErrNotColony) {
			// A block or sign-in page in front of Colony says nothing about the credential.
			if !transport.FromColony(res) {
				return transport.NotColony(res)
			}
			if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
				return errRejected
			}
		}
		return err
	}
	defer c.CloseNow()
	c.SetReadLimit(1 << 20)

	s := &session{r: r, c: c, client: client}
	sctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer s.stopCollectors()

	hello := r.hello()
	s.toldFailed = hello.FailedUpdate != nil
	if err := s.send(sctx, hello); err != nil {
		return err
	}
	go s.keepalive(sctx, cancel)

	for {
		_, raw, err := c.Read(sctx)
		if err != nil {
			if status := websocket.CloseStatus(err); status == 4001 {
				return errRejected
			}
			return err
		}
		var env protocol.Envelope
		if err := json.Unmarshal(raw, &env); err != nil {
			r.Log.Warn("ignored a malformed message from Colony", "err", err)
			continue
		}
		s.handle(sctx, env.Type, raw)
	}
}

func (r *Runner) hello() protocol.Hello {
	infos := make([]protocol.CollectorInfo, 0, len(r.Collectors))
	left := map[string]bool{}
	for _, o := range r.OptIn {
		left[o.Name] = o.Version > 0
	}
	for _, col := range r.Collectors {
		if left[col.Name()] {
			continue
		}
		info := protocol.CollectorInfo{Name: col.Name(), Version: col.Version()}
		if a, ok := col.(collectors.Actor); ok {
			info.Actions = a.Actions()
		}
		infos = append(infos, info)
	}
	var failed *protocol.FailedUpdate
	if r.FailedUpdate != nil {
		if v, why, ok := r.FailedUpdate(); ok {
			failed = &protocol.FailedUpdate{Version: v, Error: why}
		}
	}
	return protocol.Hello{
		Type:             "hello",
		Protocol:         protocol.Version,
		Version:          r.Version,
		OS:               runtime.GOOS,
		Arch:             runtime.GOARCH,
		Hostname:         collectors.Hostname(),
		Platform:         r.Platform,
		Container:        r.Container,
		AllowActions:     r.Config.AllowActions,
		CanUpdate:        r.Updater != nil,
		SelfUpdate:       r.UpdatesOff == "",
		DomainController: r.DomainController,
		Collectors:       infos,
		OptIn:            r.OptIn,
		FailedUpdate:     failed,
	}
}

type session struct {
	r      *Runner
	c      *websocket.Conn
	client *http.Client

	mu        sync.Mutex
	stopColl  context.CancelFunc
	wg        sync.WaitGroup
	updating  bool
	connected bool
	// toldFailed: this session's hello carried a rolled-back update.
	toldFailed bool
}

func (s *session) send(ctx context.Context, v any) error {
	wctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	return wsjson.Write(wctx, s.c, v)
}

func (s *session) keepalive(ctx context.Context, cancel context.CancelFunc) {
	t := time.NewTicker(pingEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			pctx, done := context.WithTimeout(ctx, 15*time.Second)
			err := s.c.Ping(pctx)
			done()
			if err != nil && ctx.Err() == nil {
				s.r.Log.Warn("Colony stopped answering pings", "err", err)
				cancel()
				return
			}
		}
	}
}

func (s *session) handle(ctx context.Context, typ string, raw []byte) {
	switch typ {
	case "config":
		var m protocol.Config
		if err := json.Unmarshal(raw, &m); err != nil {
			s.r.Log.Warn("bad config message", "err", err)
			return
		}
		s.applyConfig(ctx, m)
	case "action.request":
		var m protocol.ActionRequest
		if err := json.Unmarshal(raw, &m); err != nil {
			return
		}
		go s.runAction(ctx, m)
	case "update.offer":
		var m protocol.UpdateOffer
		if err := json.Unmarshal(raw, &m); err != nil {
			return
		}
		go s.update(ctx, m)
	default:
		s.r.Log.Debug("ignored message", "type", typ)
	}
}

func (s *session) applyConfig(ctx context.Context, m protocol.Config) {
	s.stopCollectors()
	if !s.connected {
		s.connected = true
		s.r.Log.Info("connected to Colony", "server", s.r.Config.Server, "agent", m.AgentID)
		if !m.Compatible {
			s.r.Log.Warn("Colony says this agent version needs an update; running with limited features")
		}
		if s.r.OnConnected != nil {
			s.r.OnConnected()
		}
		if s.toldFailed && s.r.FailedUpdateSent != nil {
			s.r.FailedUpdateSent()
		}
	}
	cctx, cancel := context.WithCancel(ctx)
	s.mu.Lock()
	s.stopColl = cancel
	s.mu.Unlock()
	var on []string
	for _, col := range s.r.Collectors {
		cc, ok := m.Collectors[col.Name()]
		if !ok {
			continue
		}
		if t, ok := col.(collectors.Targeted); ok && len(cc.Targets) > 0 {
			set, err := t.WithTargets(cc.Targets)
			if err != nil {
				s.r.Log.Warn("ignored what Colony asked a collector to read", "collector", col.Name(), "err", err)
				continue
			}
			col = set
		}
		on = append(on, col.Name())
		interval := max(time.Duration(cc.IntervalSec)*time.Second, minInterval)
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			s.collectLoop(cctx, col, interval)
		}()
	}
	s.r.Log.Info("collectors configured", "on", strings.Join(on, ","))
}

func (s *session) stopCollectors() {
	s.mu.Lock()
	stop := s.stopColl
	s.stopColl = nil
	s.mu.Unlock()
	if stop != nil {
		stop()
		s.wg.Wait()
	}
}

func (s *session) collectLoop(ctx context.Context, col collectors.Collector, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		cctx, cancel := context.WithTimeout(ctx, every)
		data, err := col.Collect(cctx)
		cancel()
		if ctx.Err() != nil {
			return
		}
		msg := protocol.Sample{Type: "sample", Collector: col.Name(), At: time.Now().UTC().Format(time.RFC3339)}
		if err != nil {
			msg.Error = err.Error()
		} else {
			msg.Data = data
		}
		if err := s.send(ctx, msg); err != nil {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (s *session) runAction(ctx context.Context, m protocol.ActionRequest) {
	res := protocol.ActionResult{Type: "action.result", ID: m.ID}
	data, err := s.act(ctx, m)
	if err != nil {
		res.Error = err.Error()
	} else {
		res.OK, res.Data = true, data
	}
	if err := s.send(ctx, res); err != nil {
		s.r.Log.Warn("couldn't send an action result", "err", err)
	}
}

func (s *session) act(ctx context.Context, m protocol.ActionRequest) (any, error) {
	// Read-only by default: nothing runs unless the agent was installed allowing actions.
	if !s.r.Config.AllowActions {
		s.r.Log.Warn("refused an action: this agent doesn't allow actions", "collector", m.Collector, "action", m.Action)
		return nil, errors.New("this agent was installed read-only (without --allow-actions), so it refuses actions")
	}
	for _, col := range s.r.Collectors {
		if col.Name() != m.Collector {
			continue
		}
		a, ok := col.(collectors.Actor)
		if !ok || !slices.Contains(a.Actions(), m.Action) {
			break
		}
		actx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		s.r.Log.Info("running action", "collector", m.Collector, "action", m.Action, "id", m.ID)
		return a.Act(actx, m.Action, m.Params)
	}
	return nil, fmt.Errorf("%w %s.%s", collectors.ErrUnknownAction, m.Collector, m.Action)
}

func (s *session) update(ctx context.Context, offer protocol.UpdateOffer) {
	status := protocol.UpdateStatus{Type: "update.status", Version: offer.Version}
	if s.r.Updater == nil {
		status.State = "skipped"
		status.Error = "this agent can't update itself (Docker: pull the new image)"
		if s.r.UpdatesOff != "" {
			status.Error = s.r.UpdatesOff
		}
		s.r.Log.Warn("update offer ignored", "version", offer.Version, "reason", status.Error)
		_ = s.send(ctx, status)
		return
	}
	s.mu.Lock()
	if s.updating {
		s.mu.Unlock()
		return
	}
	s.updating = true
	s.mu.Unlock()
	defer func() { s.mu.Lock(); s.updating = false; s.mu.Unlock() }()

	s.r.Log.Info("updating", "from", s.r.Version, "to", offer.Version)
	status.State = "downloading"
	_ = s.send(ctx, status)
	uctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	if err := s.r.Updater.Apply(uctx, s.client, s.r.Config.Server, offer); err != nil {
		status.State, status.Error = "failed", err.Error()
		if errors.Is(err, update.ErrRejected) {
			// Unsigned, wrongly signed or not newer: kept on this host's log and Colony's.
			s.r.Log.Error("update rejected", "version", offer.Version, "url", offer.URL, "sha256", offer.SHA256, "reason", err)
			status.State = "rejected"
		} else {
			s.r.Log.Error("update failed", "err", err)
		}
		_ = s.send(ctx, status)
		return
	}
	status.State = "installed"
	_ = s.send(ctx, status)
	_ = s.c.Close(websocket.StatusNormalClosure, "restarting after update")
	if s.r.Restart != nil {
		s.r.Restart()
	}
}
