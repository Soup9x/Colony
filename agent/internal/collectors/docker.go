package collectors

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

// Docker lists the host's containers through the Docker Engine API on the local socket, and
// starts, stops or restarts one when Colony asks (only if the agent allows actions, and only
// after the user confirmed in Colony). It never runs anything else: no exec, no create, no
// image pulls.
type Docker struct {
	// Socket is the Engine API's Unix socket. Empty: $DOCKER_HOST (unix://) or
	// /var/run/docker.sock.
	Socket string

	once     sync.Once
	client   *http.Client
	mu       sync.Mutex
	prev     map[string]usageSample
	engine   *DockerEngine
	engineAt time.Time

	// Disk use per container (full id), from a slow listing with sizes (see refreshSizes).
	sizes   map[string]containerSize
	sizesAt time.Time
	sizing  bool
	// now and sizeEvery are replaceable in tests.
	now       func() time.Time
	sizeEvery time.Duration
}

type containerSize struct{ rw, rootFs int64 }

// DockerData is one reading. Available is false on hosts without Docker (or when the agent
// can't reach it); Reason says why.
type DockerData struct {
	Available  bool              `json:"available"`
	Reason     string            `json:"reason,omitempty"`
	Engine     *DockerEngine     `json:"engine,omitempty"`
	Containers []DockerContainer `json:"containers"`
	// Truncated is set when the host has more containers than one reading carries.
	Truncated bool `json:"truncated,omitempty"`
}

// DockerEngine describes the Docker daemon.
type DockerEngine struct {
	Version    string `json:"version"`
	APIVersion string `json:"apiVersion"`
	OS         string `json:"os"`
	Arch       string `json:"arch"`
}

// DockerPort is a published or exposed port.
type DockerPort struct {
	Private int    `json:"private"`
	Public  int    `json:"public,omitempty"`
	Type    string `json:"type"`
	IP      string `json:"ip,omitempty"`
}

// DockerContainer is one container.
type DockerContainer struct {
	ID      string `json:"id"` // 12 characters
	Name    string `json:"name"`
	Image   string `json:"image"`
	State   string `json:"state"` // created | running | paused | restarting | removing | exited | dead
	Status  string `json:"status"`
	Health  string `json:"health,omitempty"` // healthy | unhealthy | starting
	Created int64  `json:"created"`          // Unix seconds
	// StartedAt is when a running container started (RFC 3339).
	StartedAt    string       `json:"startedAt,omitempty"`
	RestartCount int          `json:"restartCount,omitempty"`
	Ports        []DockerPort `json:"ports,omitempty"`
	// Compose project and service, from the container's labels.
	Project string `json:"project,omitempty"`
	Service string `json:"service,omitempty"`
	// CPUPercent is of one CPU (200 = two CPUs busy); absent on the first reading.
	CPUPercent *float64 `json:"cpuPercent,omitempty"`
	MemBytes   *uint64  `json:"memBytes,omitempty"`
	MemLimit   *uint64  `json:"memLimit,omitempty"`
	// CPUs is how many CPUs the container may be scheduled on (CPUPercent goes up to 100 × this).
	CPUs int `json:"cpus,omitempty"`
	// Bytes per second since the previous reading: network (absent with host networking,
	// where Docker doesn't count per container) and block devices.
	NetRxBps      *float64 `json:"netRxBps,omitempty"`
	NetTxBps      *float64 `json:"netTxBps,omitempty"`
	DiskReadBps   *float64 `json:"diskReadBps,omitempty"`
	DiskWriteBps  *float64 `json:"diskWriteBps,omitempty"`
	RestartPolicy string   `json:"restartPolicy,omitempty"`
	Networks      []string `json:"networks,omitempty"`
	// DiskBytes is what the container wrote to its own layer; ImageBytes its image (shared
	// with other containers of that image). Volumes aren't included. Measured every
	// sizeInterval; absent until the first measurement.
	DiskBytes  *uint64 `json:"diskBytes,omitempty"`
	ImageBytes *uint64 `json:"imageBytes,omitempty"`
}

// usageSample is a container's running totals at one reading, to work out rates from the next.
type usageSample struct {
	at            time.Time
	total, system uint64 // CPU time
	net, blk      bool   // whether Docker reported these
	rx, tx        uint64
	read, write   uint64
}

const (
	// MaxContainers keeps a reading well under the protocol's 1 MiB message cap.
	MaxContainers   = 500
	dockerParallel  = 8
	maxNetworks     = 10
	engineCacheTime = 10 * time.Minute
	// sizeInterval: Docker measures sizes by walking each container's files, which can take
	// minutes on a busy host, so it runs in the background this often, not every reading.
	sizeInterval = 10 * time.Minute
	sizeTimeout  = 5 * time.Minute
)

func (d *Docker) Name() string      { return "docker" }
func (d *Docker) Version() int      { return 1 }
func (d *Docker) Actions() []string { return []string{"start", "stop", "restart"} }

func (d *Docker) socket() string {
	if d.Socket != "" {
		return d.Socket
	}
	if h := os.Getenv("DOCKER_HOST"); strings.HasPrefix(h, "unix://") {
		return strings.TrimPrefix(h, "unix://")
	}
	return "/var/run/docker.sock"
}

func (d *Docker) http() *http.Client {
	d.once.Do(func() {
		sock := d.socket()
		d.client = &http.Client{
			Transport: &http.Transport{
				DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
					var dl net.Dialer
					return dl.DialContext(ctx, "unix", sock)
				},
				MaxIdleConns:    dockerParallel,
				IdleConnTimeout: 30 * time.Second,
			},
		}
		d.prev = map[string]usageSample{}
	})
	return d.client
}

// dockerError is an answer from the Engine API that isn't a success.
type dockerError struct {
	Status  int
	Message string
}

func (e *dockerError) Error() string { return e.Message }

func (d *Docker) do(ctx context.Context, method, path string, out any) error {
	req, err := http.NewRequestWithContext(ctx, method, "http://docker"+path, nil)
	if err != nil {
		return err
	}
	res, err := d.http().Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if err != nil {
		return err
	}
	if res.StatusCode >= 300 && res.StatusCode != http.StatusNotModified {
		var m struct {
			Message string `json:"message"`
		}
		_ = json.Unmarshal(body, &m)
		if m.Message == "" {
			m.Message = fmt.Sprintf("Docker answered %d", res.StatusCode)
		}
		return &dockerError{Status: res.StatusCode, Message: m.Message}
	}
	if out == nil || len(body) == 0 {
		return nil
	}
	return json.Unmarshal(body, out)
}

// unavailable explains why Docker can't be reached, or returns "" for other errors.
func unavailable(err error) string {
	var op *net.OpError
	if !errors.As(err, &op) || op.Op != "dial" {
		return ""
	}
	switch {
	case errors.Is(err, os.ErrNotExist):
		return "Docker isn't installed on this host (no Docker socket)."
	case errors.Is(err, os.ErrPermission):
		return "The agent isn't allowed to use the Docker socket."
	default:
		return "Docker isn't running: " + op.Err.Error()
	}
}

type apiContainer struct {
	ID      string   `json:"Id"`
	Names   []string `json:"Names"`
	Image   string   `json:"Image"`
	State   string   `json:"State"`
	Status  string   `json:"Status"`
	Created int64    `json:"Created"`
	Ports   []struct {
		IP          string `json:"IP"`
		PrivatePort int    `json:"PrivatePort"`
		PublicPort  int    `json:"PublicPort"`
		Type        string `json:"Type"`
	} `json:"Ports"`
	Labels          map[string]string `json:"Labels"`
	NetworkSettings struct {
		Networks map[string]struct{} `json:"Networks"`
	} `json:"NetworkSettings"`
}

type apiInspect struct {
	RestartCount int `json:"RestartCount"`
	State        struct {
		StartedAt string `json:"StartedAt"`
		Health    *struct {
			Status string `json:"Status"`
		} `json:"Health"`
	} `json:"State"`
	HostConfig struct {
		RestartPolicy struct {
			Name string `json:"Name"`
		} `json:"RestartPolicy"`
	} `json:"HostConfig"`
}

type apiStats struct {
	Networks map[string]struct {
		RxBytes uint64 `json:"rx_bytes"`
		TxBytes uint64 `json:"tx_bytes"`
	} `json:"networks"`
	BlkioStats struct {
		Bytes []struct {
			Op    string `json:"op"`
			Value uint64 `json:"value"`
		} `json:"io_service_bytes_recursive"`
	} `json:"blkio_stats"`
	CPUStats struct {
		CPUUsage struct {
			TotalUsage uint64 `json:"total_usage"`
		} `json:"cpu_usage"`
		SystemUsage uint64 `json:"system_cpu_usage"`
		OnlineCPUs  int    `json:"online_cpus"`
	} `json:"cpu_stats"`
	MemoryStats struct {
		Usage uint64            `json:"usage"`
		Limit uint64            `json:"limit"`
		Stats map[string]uint64 `json:"stats"`
	} `json:"memory_stats"`
}

func (d *Docker) Collect(ctx context.Context) (any, error) {
	var list []apiContainer
	if err := d.do(ctx, http.MethodGet, "/containers/json?all=1", &list); err != nil {
		if why := unavailable(err); why != "" {
			return DockerData{Available: false, Reason: why, Containers: []DockerContainer{}}, nil
		}
		return nil, fmt.Errorf("listing containers: %w", err)
	}
	out := DockerData{Available: true, Engine: d.engineInfo(ctx), Containers: make([]DockerContainer, 0, len(list))}
	if len(list) > MaxContainers {
		list, out.Truncated = list[:MaxContainers], true
	}
	for _, c := range list {
		out.Containers = append(out.Containers, fromAPI(c))
	}
	d.withSizes(list, out.Containers)

	// Details for running containers (start time, health, CPU and memory), a few at a time.
	sem := make(chan struct{}, dockerParallel)
	var wg sync.WaitGroup
	seen := map[string]bool{}
	for i := range out.Containers {
		c := &out.Containers[i]
		full := list[i].ID
		seen[full] = true
		if c.State != "running" && c.State != "restarting" && c.State != "paused" {
			continue
		}
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			d.details(ctx, full, c)
		}()
	}
	wg.Wait()
	d.mu.Lock()
	for id := range d.prev {
		if !seen[id] {
			delete(d.prev, id)
		}
	}
	d.mu.Unlock()
	slices.SortFunc(out.Containers, func(a, b DockerContainer) int { return strings.Compare(a.Name, b.Name) })
	return out, nil
}

// withSizes adds the last measured disk use to each container, and starts a new measurement
// in the background when the last one is older than sizeInterval.
func (d *Docker) withSizes(list []apiContainer, cs []DockerContainer) {
	d.mu.Lock()
	defer d.mu.Unlock()
	now, every := time.Now, sizeInterval
	if d.now != nil {
		now = d.now
	}
	if d.sizeEvery > 0 {
		every = d.sizeEvery
	}
	if !d.sizing && now().Sub(d.sizesAt) >= every {
		d.sizing = true
		go d.refreshSizes()
	}
	for i := range cs {
		s, ok := d.sizes[list[i].ID]
		if !ok {
			continue
		}
		rw, img := uint64(max(s.rw, 0)), uint64(max(s.rootFs-s.rw, 0))
		cs[i].DiskBytes, cs[i].ImageBytes = &rw, &img
	}
}

// refreshSizes lists the containers with their sizes (`size=1`: SizeRw is the container's
// own layer, SizeRootFs that plus its image). On failure the previous sizes stay and the
// next try waits a full interval, so a slow Docker isn't asked again and again.
func (d *Docker) refreshSizes() {
	ctx, cancel := context.WithTimeout(context.Background(), sizeTimeout)
	defer cancel()
	var list []struct {
		ID         string `json:"Id"`
		SizeRw     int64  `json:"SizeRw"`
		SizeRootFs int64  `json:"SizeRootFs"`
	}
	err := d.do(ctx, http.MethodGet, "/containers/json?all=1&size=1", &list)
	d.mu.Lock()
	defer d.mu.Unlock()
	d.sizing = false
	if d.now != nil {
		d.sizesAt = d.now()
	} else {
		d.sizesAt = time.Now()
	}
	if err != nil {
		return
	}
	d.sizes = make(map[string]containerSize, len(list))
	for _, c := range list {
		d.sizes[c.ID] = containerSize{rw: c.SizeRw, rootFs: c.SizeRootFs}
	}
}

func fromAPI(c apiContainer) DockerContainer {
	name := c.ID
	if len(c.Names) > 0 {
		name = strings.TrimPrefix(c.Names[0], "/")
	}
	out := DockerContainer{
		ID:      shortID(c.ID),
		Name:    name,
		Image:   c.Image,
		State:   c.State,
		Status:  c.Status,
		Created: c.Created,
		Project: c.Labels["com.docker.compose.project"],
		Service: c.Labels["com.docker.compose.service"],
	}
	seen := map[DockerPort]bool{}
	for _, p := range c.Ports {
		port := DockerPort{Private: p.PrivatePort, Public: p.PublicPort, Type: p.Type, IP: p.IP}
		// Docker lists a port published on 0.0.0.0 and :: twice.
		key := port
		key.IP = ""
		if seen[key] {
			continue
		}
		seen[key] = true
		out.Ports = append(out.Ports, port)
	}
	for n := range c.NetworkSettings.Networks {
		out.Networks = append(out.Networks, n)
	}
	slices.Sort(out.Networks)
	if len(out.Networks) > maxNetworks {
		out.Networks = out.Networks[:maxNetworks]
	}
	return out
}

func shortID(id string) string {
	if len(id) > 12 {
		return id[:12]
	}
	return id
}

func (d *Docker) details(ctx context.Context, id string, c *DockerContainer) {
	var ins apiInspect
	if err := d.do(ctx, http.MethodGet, "/containers/"+id+"/json", &ins); err == nil {
		if t, err := time.Parse(time.RFC3339Nano, ins.State.StartedAt); err == nil && t.Year() > 1 {
			c.StartedAt = t.UTC().Format(time.RFC3339)
		}
		c.RestartCount = ins.RestartCount
		c.RestartPolicy = ins.HostConfig.RestartPolicy.Name
		if ins.State.Health != nil && ins.State.Health.Status != "none" {
			c.Health = ins.State.Health.Status
		}
	}
	if c.State != "running" {
		return
	}
	var st apiStats
	if err := d.do(ctx, http.MethodGet, "/containers/"+id+"/stats?stream=false&one-shot=true", &st); err != nil {
		return
	}
	if st.MemoryStats.Usage > 0 {
		used := st.MemoryStats.Usage
		// What `docker stats` shows: without the page cache that can be dropped.
		if cache, ok := st.MemoryStats.Stats["inactive_file"]; ok && cache < used {
			used -= cache
		} else if cache, ok := st.MemoryStats.Stats["total_inactive_file"]; ok && cache < used {
			used -= cache
		}
		lim := st.MemoryStats.Limit
		c.MemBytes, c.MemLimit = &used, &lim
	}
	now := usageSample{at: time.Now(), total: st.CPUStats.CPUUsage.TotalUsage, system: st.CPUStats.SystemUsage}
	if d.now != nil {
		now.at = d.now()
	}
	for _, n := range st.Networks {
		now.net = true
		now.rx += n.RxBytes
		now.tx += n.TxBytes
	}
	for _, b := range st.BlkioStats.Bytes {
		switch strings.ToLower(b.Op) { // "Read" with cgroup v1, "read" with v2
		case "read":
			now.blk = true
			now.read += b.Value
		case "write":
			now.blk = true
			now.write += b.Value
		}
	}
	d.mu.Lock()
	prev, ok := d.prev[id]
	d.prev[id] = now
	d.mu.Unlock()
	cpus := st.CPUStats.OnlineCPUs
	c.CPUs = cpus
	if !ok {
		return
	}
	if cpus > 0 && now.system > prev.system && now.total >= prev.total {
		p := float64(now.total-prev.total) / float64(now.system-prev.system) * float64(cpus) * 100
		p = float64(int(p*10+0.5)) / 10
		c.CPUPercent = &p
	}
	secs := now.at.Sub(prev.at).Seconds()
	if now.net && prev.net {
		c.NetRxBps, c.NetTxBps = perSecond(prev.rx, now.rx, secs), perSecond(prev.tx, now.tx, secs)
	}
	if now.blk && prev.blk {
		c.DiskReadBps, c.DiskWriteBps = perSecond(prev.read, now.read, secs), perSecond(prev.write, now.write, secs)
	}
}

// perSecond is the rate between two running totals, or nil when it can't be known: no time
// passed, or the total went back (the container restarted).
func perSecond(before, after uint64, secs float64) *float64 {
	if secs <= 0 || after < before {
		return nil
	}
	r := math.Round(float64(after-before) / secs)
	return &r
}

func (d *Docker) engineInfo(ctx context.Context) *DockerEngine {
	d.mu.Lock()
	cached, at := d.engine, d.engineAt
	d.mu.Unlock()
	if cached != nil && time.Since(at) < engineCacheTime {
		return cached
	}
	var v struct {
		Version    string `json:"Version"`
		APIVersion string `json:"ApiVersion"`
		Os         string `json:"Os"`
		Arch       string `json:"Arch"`
	}
	if err := d.do(ctx, http.MethodGet, "/version", &v); err != nil {
		return cached
	}
	e := &DockerEngine{Version: v.Version, APIVersion: v.APIVersion, OS: v.Os, Arch: v.Arch}
	d.mu.Lock()
	d.engine, d.engineAt = e, time.Now()
	d.mu.Unlock()
	return e
}

// containerRef is a container id (or its start) or name, as Docker accepts them.
var containerRef = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`)

// DockerActionParams names the container an action is for.
type DockerActionParams struct {
	ID string `json:"id"`
}

// DockerActionResult is the container's state after the action.
type DockerActionResult struct {
	ID    string `json:"id"`
	State string `json:"state"`
}

func (d *Docker) Act(ctx context.Context, action string, raw json.RawMessage) (any, error) {
	if !slices.Contains(d.Actions(), action) {
		return nil, fmt.Errorf("%w docker.%s", ErrUnknownAction, action)
	}
	var p DockerActionParams
	if err := json.Unmarshal(raw, &p); err != nil || !containerRef.MatchString(p.ID) {
		return nil, errors.New("the action needs a container id or name")
	}
	path := "/containers/" + url.PathEscape(p.ID) + "/" + action
	if action != "start" {
		path += "?t=10" // seconds before Docker kills it
	}
	if err := d.do(ctx, http.MethodPost, path, nil); err != nil {
		var de *dockerError
		if errors.As(err, &de) && de.Status == http.StatusNotFound {
			return nil, fmt.Errorf("there's no container %q on this host", p.ID)
		}
		if why := unavailable(err); why != "" {
			return nil, errors.New(why)
		}
		return nil, err
	}
	var after struct {
		ID    string `json:"Id"`
		State struct {
			Status string `json:"Status"`
		} `json:"State"`
	}
	if err := d.do(ctx, http.MethodGet, "/containers/"+url.PathEscape(p.ID)+"/json", &after); err != nil {
		return DockerActionResult{ID: p.ID}, nil
	}
	return DockerActionResult{ID: shortID(after.ID), State: after.State.Status}, nil
}
