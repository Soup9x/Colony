package collectors

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeEngine serves a few Engine API routes on a Unix socket.
type fakeEngine struct {
	mu      sync.Mutex
	cpu     uint64
	system  uint64
	running map[string]bool
	posts   []string
	sized   int // listings with size=1
}

func (f *fakeEngine) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /version", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"Version":"29.1.0","ApiVersion":"1.52","Os":"linux","Arch":"amd64"}`))
	})
	mux.HandleFunc("GET /containers/json", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("all") != "1" {
			http.Error(w, "want all", 400)
			return
		}
		f.mu.Lock()
		defer f.mu.Unlock()
		state := func(id string) (string, string) {
			if f.running[id] {
				return "running", "Up 2 hours (healthy)"
			}
			return "exited", "Exited (0) 3 days ago"
		}
		ws, wst := state("aaaaaaaaaaaaaaaa")
		ds, dst := state("bbbbbbbbbbbbbbbb")
		if r.URL.Query().Get("size") == "1" {
			f.sized++
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"Id": "aaaaaaaaaaaaaaaa", "SizeRw": 5 << 20, "SizeRootFs": 200 << 20},
				{"Id": "bbbbbbbbbbbbbbbb", "SizeRw": 1 << 30, "SizeRootFs": (1 << 30) + (400 << 20)},
			})
			return
		}
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{"Id": "aaaaaaaaaaaaaaaa", "Names": []string{"/web"}, "Image": "nginx:1.27", "State": ws, "Status": wst, "Created": 1700000000,
				"Ports":           []map[string]any{{"IP": "0.0.0.0", "PrivatePort": 80, "PublicPort": 8080, "Type": "tcp"}, {"IP": "::", "PrivatePort": 80, "PublicPort": 8080, "Type": "tcp"}},
				"Labels":          map[string]string{"com.docker.compose.project": "site", "com.docker.compose.service": "web"},
				"NetworkSettings": map[string]any{"Networks": map[string]any{"site_default": map[string]any{"IPAddress": "172.18.0.2"}, "proxy": map[string]any{}}}},
			{"Id": "bbbbbbbbbbbbbbbb", "Names": []string{"/db"}, "Image": "postgres:18", "State": ds, "Status": dst, "Created": 1700000001},
		})
	})
	mux.HandleFunc("GET /containers/{id}/json", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		f.mu.Lock()
		defer f.mu.Unlock()
		full := map[string]string{"web": "aaaaaaaaaaaaaaaa", "db": "bbbbbbbbbbbbbbbb", "aaaaaaaaaaaaaaaa": "aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb": "bbbbbbbbbbbbbbbb"}[id]
		if full == "" {
			w.WriteHeader(404)
			_, _ = w.Write([]byte(`{"message":"No such container: ` + id + `"}`))
			return
		}
		st := "exited"
		if f.running[full] {
			st = "running"
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"Id": full, "RestartCount": 2,
			"Config":     map[string]any{"Env": []string{"DB_PASSWORD=hunter2"}},
			"HostConfig": map[string]any{"RestartPolicy": map[string]any{"Name": "unless-stopped"}},
			"State":      map[string]any{"Status": st, "StartedAt": "2026-12-18T10:00:00.123456789Z", "Health": map[string]any{"Status": "healthy"}}})
	})
	mux.HandleFunc("GET /containers/{id}/stats", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("one-shot") != "true" || r.URL.Query().Get("stream") != "false" {
			http.Error(w, "want one-shot", 400)
			return
		}
		f.mu.Lock()
		f.cpu += 50
		f.system += 1000
		cpu, sys := f.cpu, f.system
		f.mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]any{
			"cpu_stats": map[string]any{"cpu_usage": map[string]any{"total_usage": cpu}, "system_cpu_usage": sys, "online_cpus": 4},
			"networks": map[string]any{
				"eth0": map[string]any{"rx_bytes": cpu * 1000, "tx_bytes": cpu * 10},
				"eth1": map[string]any{"rx_bytes": cpu * 1000, "tx_bytes": 0}},
			"blkio_stats": map[string]any{"io_service_bytes_recursive": []map[string]any{
				{"op": "read", "value": 4096}, {"op": "write", "value": cpu * 100}}},
			"memory_stats": map[string]any{"usage": 300 << 20, "limit": 1 << 30, "stats": map[string]any{"inactive_file": 100 << 20}},
		})
	})
	mux.HandleFunc("POST /containers/{id}/{action}", func(w http.ResponseWriter, r *http.Request) {
		id, action := r.PathValue("id"), r.PathValue("action")
		f.mu.Lock()
		defer f.mu.Unlock()
		f.posts = append(f.posts, action+" "+id+" "+r.URL.RawQuery)
		full := map[string]string{"web": "aaaaaaaaaaaaaaaa", "db": "bbbbbbbbbbbbbbbb"}[id]
		if full == "" {
			w.WriteHeader(404)
			_, _ = w.Write([]byte(`{"message":"No such container: ` + id + `"}`))
			return
		}
		f.running[full] = action != "stop"
		w.WriteHeader(204)
	})
	return mux
}

func startEngine(t *testing.T) (*fakeEngine, string) {
	t.Helper()
	// Unix socket paths are short; t.TempDir() can be too long on some systems.
	dir, err := os.MkdirTemp("", "dk")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	sock := filepath.Join(dir, "d.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeEngine{running: map[string]bool{"aaaaaaaaaaaaaaaa": true}}
	srv := &http.Server{Handler: f.handler()}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })
	return f, sock
}

func TestDockerCollect(t *testing.T) {
	_, sock := startEngine(t)
	d := &Docker{Socket: sock}
	ctx := context.Background()

	first, err := d.Collect(ctx)
	if err != nil {
		t.Fatal(err)
	}
	data := first.(DockerData)
	if !data.Available || data.Engine == nil || data.Engine.Version != "29.1.0" {
		t.Fatalf("engine: %+v", data)
	}
	if len(data.Containers) != 2 || data.Containers[0].Name != "db" || data.Containers[1].Name != "web" {
		t.Fatalf("containers (sorted by name): %+v", data.Containers)
	}
	web, db := data.Containers[1], data.Containers[0]
	if web.ID != "aaaaaaaaaaaa" || web.State != "running" || web.Health != "healthy" || web.RestartCount != 2 ||
		web.StartedAt != "2026-12-18T10:00:00Z" || web.Project != "site" || web.Service != "web" {
		t.Fatalf("web: %+v", web)
	}
	if len(web.Ports) != 1 || web.Ports[0].Public != 8080 {
		t.Fatalf("ports (IPv4 and IPv6 listed once): %+v", web.Ports)
	}
	if web.MemBytes == nil || *web.MemBytes != 200<<20 || *web.MemLimit != 1<<30 {
		t.Fatalf("memory without inactive page cache: %v", web.MemBytes)
	}
	if web.CPUPercent != nil {
		t.Fatalf("no CPU on the first reading, got %v", *web.CPUPercent)
	}
	if db.State != "exited" || db.StartedAt != "" || db.MemBytes != nil || db.Health != "" {
		t.Fatalf("stopped container gets no details: %+v", db)
	}

	second, _ := d.Collect(ctx)
	web = second.(DockerData).Containers[1]
	// 50 of 1000 system ticks on 4 CPUs = 20% of one CPU.
	if web.CPUPercent == nil || *web.CPUPercent != 20 {
		t.Fatalf("cpu: %v", web.CPUPercent)
	}
}

func TestDockerRates(t *testing.T) {
	_, sock := startEngine(t)
	now := time.Unix(1_800_000_000, 0)
	d := &Docker{Socket: sock, now: func() time.Time { return now }}
	first, _ := d.Collect(context.Background())
	if web := first.(DockerData).Containers[1]; web.NetRxBps != nil || web.DiskReadBps != nil {
		t.Fatalf("no rates on the first reading: %+v", web)
	}
	now = now.Add(10 * time.Second)
	second, _ := d.Collect(context.Background())
	db, web := second.(DockerData).Containers[0], second.(DockerData).Containers[1]
	// The counters grow by 50 a reading: 2 × 50 000 bytes received in 10 s, both interfaces.
	if web.NetRxBps == nil || *web.NetRxBps != 10000 || *web.NetTxBps != 50 {
		t.Fatalf("network: %v %v", web.NetRxBps, web.NetTxBps)
	}
	if web.DiskReadBps == nil || *web.DiskReadBps != 0 || *web.DiskWriteBps != 500 {
		t.Fatalf("disk: %v %v", web.DiskReadBps, web.DiskWriteBps)
	}
	if web.CPUs != 4 || web.RestartPolicy != "unless-stopped" || strings.Join(web.Networks, ",") != "proxy,site_default" {
		t.Fatalf("details: %+v", web)
	}
	if db.NetRxBps != nil || db.CPUs != 0 {
		t.Fatalf("a stopped container has no rates: %+v", db)
	}
	if b, _ := json.Marshal(second); strings.Contains(string(b), "hunter2") {
		t.Fatal("a container's environment left the host")
	}
	if perSecond(10, 5, 1) != nil || perSecond(1, 2, 0) != nil {
		t.Fatal("a rate from a counter that went back, or no time")
	}
}

func TestDockerUnavailable(t *testing.T) {
	d := &Docker{Socket: filepath.Join(t.TempDir(), "missing.sock")}
	got, err := d.Collect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	data := got.(DockerData)
	if data.Available || !strings.Contains(data.Reason, "isn't installed") || data.Containers == nil {
		t.Fatalf("%+v", data)
	}
	b, _ := json.Marshal(data)
	if !strings.Contains(string(b), `"containers":[]`) {
		t.Fatalf("containers is an empty list, not null: %s", b)
	}
}

func TestDockerActions(t *testing.T) {
	f, sock := startEngine(t)
	d := &Docker{Socket: sock}
	ctx := context.Background()

	res, err := d.Act(ctx, "stop", json.RawMessage(`{"id":"web"}`))
	if err != nil {
		t.Fatal(err)
	}
	if r := res.(DockerActionResult); r.ID != "aaaaaaaaaaaa" || r.State != "exited" {
		t.Fatalf("%+v", r)
	}
	if _, err := d.Act(ctx, "start", json.RawMessage(`{"id":"web"}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Act(ctx, "restart", json.RawMessage(`{"id":"db"}`)); err != nil {
		t.Fatal(err)
	}
	want := []string{"stop web t=10", "start web ", "restart db t=10"}
	if strings.Join(f.posts, "|") != strings.Join(want, "|") {
		t.Fatalf("posts: %q", f.posts)
	}

	if _, err := d.Act(ctx, "stop", json.RawMessage(`{"id":"nope"}`)); err == nil || !strings.Contains(err.Error(), `no container "nope"`) {
		t.Fatalf("missing container: %v", err)
	}
	for _, bad := range []string{`{"id":"../../images/x"}`, `{"id":""}`, `{"id":"a b"}`, `{}`, `nope`, `{"id":"/web"}`} {
		if _, err := d.Act(ctx, "stop", json.RawMessage(bad)); err == nil {
			t.Fatalf("accepted %s", bad)
		}
	}
	for _, other := range []string{"exec", "remove", "kill", "create"} {
		if _, err := d.Act(ctx, other, json.RawMessage(`{"id":"web"}`)); err == nil {
			t.Fatalf("accepted action %s", other)
		}
	}
	if len(f.posts) != 4 { // the three above and "nope"
		t.Fatalf("nothing else reached Docker: %q", f.posts)
	}
}

func TestDockerSizes(t *testing.T) {
	f, sock := startEngine(t)
	now := time.Unix(1_800_000_000, 0)
	d := &Docker{Socket: sock, now: func() time.Time { return now }}
	ctx := context.Background()

	// The first reading starts a measurement in the background and has no sizes yet.
	first, err := d.Collect(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if c := first.(DockerData).Containers[0]; c.DiskBytes != nil {
		t.Fatalf("sizes before any measurement: %v", *c.DiskBytes)
	}
	waitFor(t, func() bool {
		d.mu.Lock()
		defer d.mu.Unlock()
		return !d.sizing && d.sizes != nil
	})

	second, _ := d.Collect(ctx)
	db, web := second.(DockerData).Containers[0], second.(DockerData).Containers[1]
	if db.DiskBytes == nil || *db.DiskBytes != 1<<30 || *db.ImageBytes != 400<<20 {
		t.Fatalf("db sizes: %v %v", db.DiskBytes, db.ImageBytes)
	}
	if web.DiskBytes == nil || *web.DiskBytes != 5<<20 || *web.ImageBytes != 195<<20 {
		t.Fatalf("web sizes: %v %v", web.DiskBytes, web.ImageBytes)
	}

	// Not measured again until the interval has passed.
	_, _ = d.Collect(ctx)
	f.mu.Lock()
	n := f.sized
	f.mu.Unlock()
	if n != 1 {
		t.Fatalf("measured %d times within the interval", n)
	}
	now = now.Add(sizeInterval)
	_, _ = d.Collect(ctx)
	waitFor(t, func() bool {
		f.mu.Lock()
		defer f.mu.Unlock()
		return f.sized == 2
	})
}

func waitFor(t *testing.T, ok func() bool) {
	t.Helper()
	for range 200 {
		if ok() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("timed out")
}
