package collectors

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A stand-in for the speed test server: /__down sends as many bytes as asked, /__up reads
// what it gets.
func speedServer(t *testing.T, up *atomic.Int64) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/__down":
			n, _ := strconv.ParseInt(r.URL.Query().Get("bytes"), 10, 64)
			buf := make([]byte, 32<<10)
			for n > 0 {
				k := int64(len(buf))
				if k > n {
					k = n
				}
				if _, err := w.Write(buf[:k]); err != nil {
					return
				}
				n -= k
			}
		case "/__up":
			k, _ := io.Copy(io.Discard, r.Body)
			up.Add(k)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestSpeedtestMeasuresAndStopsAtItsCaps(t *testing.T) {
	var got atomic.Int64
	srv := speedServer(t, &got)
	s := &Speedtest{BaseURL: srv.URL, Duration: 2 * time.Second, MaxDown: 8 << 20, MaxUp: 4 << 20, Streams: 2}
	start := time.Now()
	v, err := s.Collect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	d := v.(SpeedtestData)
	if d.DownloadBps <= 0 || d.UploadBps <= 0 || d.PingMs <= 0 {
		t.Fatalf("missing numbers: %+v", d)
	}
	// On loopback the caps end both halves long before the two seconds each may take.
	if d.DownBytes < 8<<20 || d.DownBytes > 60<<20 {
		t.Fatalf("download moved %d bytes, want about the 8 MiB cap", d.DownBytes)
	}
	if d.UpBytes < 4<<20 || d.UpBytes > 30<<20 {
		t.Fatalf("upload moved %d bytes, want about the 4 MiB cap", d.UpBytes)
	}
	if time.Since(start) > 3500*time.Millisecond {
		t.Fatalf("took %s", time.Since(start))
	}
	if !strings.HasPrefix(srv.URL, "http://"+d.Server) {
		t.Fatalf("server = %q", d.Server)
	}
	if _, err := time.Parse(time.RFC3339, d.MeasuredAt); err != nil {
		t.Fatal(err)
	}

	// Asked again straight away (a reconnect): the same run, and no new traffic.
	before := got.Load()
	again, err := s.Collect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if again.(SpeedtestData) != d || got.Load() != before {
		t.Fatal("measured again instead of repeating the last run")
	}
}

func TestSpeedtestEndsOnTimeOnASlowLine(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/__up" {
			_, _ = io.Copy(io.Discard, r.Body)
			return
		}
		n, _ := strconv.ParseInt(r.URL.Query().Get("bytes"), 10, 64)
		f, _ := w.(http.Flusher)
		for ; n > 0; n -= 1024 {
			if _, err := w.Write(make([]byte, 1024)); err != nil {
				return
			}
			f.Flush()
			select {
			case <-r.Context().Done():
				return
			case <-time.After(5 * time.Millisecond):
			}
		}
	}))
	t.Cleanup(srv.Close)
	s := &Speedtest{BaseURL: srv.URL, Duration: 400 * time.Millisecond, Streams: 1}
	start := time.Now()
	v, err := s.Collect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	d := v.(SpeedtestData)
	// About 200 kB/s: 1.6 Mbit/s, far from the cap.
	if d.DownloadBps < 2e5 || d.DownloadBps > 5e6 || d.DownBytes > 1<<20 {
		t.Fatalf("download = %.0f bit/s over %d bytes", d.DownloadBps, d.DownBytes)
	}
	if time.Since(start) > 3*time.Second {
		t.Fatalf("took %s", time.Since(start))
	}
}

func TestSpeedtestReportsAServerThatIsDown(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	srv.Close()
	if _, err := (&Speedtest{BaseURL: srv.URL}).Collect(context.Background()); err == nil || !strings.Contains(err.Error(), "couldn't reach") {
		t.Fatalf("err = %v", err)
	}
	if _, err := (&Speedtest{BaseURL: "ftp://x"}).Collect(context.Background()); err == nil {
		t.Fatal("an ftp address was accepted")
	}
}
