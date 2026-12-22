package collectors

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// SpeedtestURL is where the test downloads from and uploads to unless the host says
// otherwise: Cloudflare's public speed test endpoints (GET /__down?bytes=N, POST /__up).
const SpeedtestURL = "https://speed.cloudflare.com"

// Speedtest measures this host's internet connection: latency, then download, then upload.
// It is off unless turned on in Colony or on the host, which can also refuse it (colony-agent
// settings --speedtest off), because every run moves real data: at most MaxDown + MaxUp bytes, and less on a slow line, where
// Duration ends each half first.
type Speedtest struct {
	// BaseURL has the two endpoints; empty means SpeedtestURL.
	BaseURL string
	// Duration is how long each of download and upload may run (default 8 s).
	Duration time.Duration
	// MaxDown and MaxUp end a half early on a fast line (default 250 MB and 100 MB).
	MaxDown, MaxUp int64
	// Streams is how many connections run at once (default 4).
	Streams int
	// MinEvery: a run younger than this is reported again instead of measured again
	// (default 30 min). The agent collects on every reconnect; the line isn't tested then.
	MinEvery time.Duration
	// Client is for tests; nil makes one.
	Client *http.Client

	mu     sync.Mutex
	last   *SpeedtestData
	lastAt time.Time
}

// SpeedtestData is one run. Rates are in bits per second.
type SpeedtestData struct {
	// MeasuredAt tells a new run from a repeated report of the last one.
	MeasuredAt  string  `json:"measuredAt"`
	Server      string  `json:"server"`
	DownloadBps float64 `json:"downloadBps"`
	UploadBps   float64 `json:"uploadBps"`
	PingMs      float64 `json:"pingMs"`
	JitterMs    float64 `json:"jitterMs"`
	DownBytes   int64   `json:"downBytes"`
	UpBytes     int64   `json:"upBytes"`
}

func (s *Speedtest) Name() string { return "speedtest" }
func (s *Speedtest) Version() int { return 1 }

func (s *Speedtest) defaults() (base string, dur time.Duration, maxDown, maxUp int64, streams int, minEvery time.Duration) {
	base, dur, maxDown, maxUp, streams, minEvery = s.BaseURL, s.Duration, s.MaxDown, s.MaxUp, s.Streams, s.MinEvery
	if base == "" {
		base = SpeedtestURL
	}
	if dur <= 0 {
		dur = 8 * time.Second
	}
	if maxDown <= 0 {
		maxDown = 250 << 20
	}
	if maxUp <= 0 {
		maxUp = 100 << 20
	}
	if streams <= 0 {
		streams = 4
	}
	if minEvery <= 0 {
		minEvery = 30 * time.Minute
	}
	return
}

func (s *Speedtest) Collect(ctx context.Context) (any, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	base, dur, maxDown, maxUp, streams, minEvery := s.defaults()
	if s.last != nil && time.Since(s.lastAt) < minEvery {
		return *s.last, nil
	}
	u, err := url.Parse(base)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return nil, fmt.Errorf("the speed test address %q isn't an http(s) URL", base)
	}
	base = strings.TrimRight(base, "/")
	client := s.Client
	if client == nil {
		t := http.DefaultTransport.(*http.Transport).Clone()
		t.MaxConnsPerHost = 0
		t.MaxIdleConnsPerHost = streams
		t.DisableCompression = true
		client = &http.Client{Transport: t}
		defer t.CloseIdleConnections()
	}

	d := SpeedtestData{MeasuredAt: time.Now().UTC().Format(time.RFC3339), Server: u.Host}
	if d.PingMs, d.JitterMs, err = latency(ctx, client, base); err != nil {
		return nil, fmt.Errorf("couldn't reach %s: %w", u.Host, err)
	}
	if d.DownBytes, d.DownloadBps, err = measure(ctx, dur, maxDown, streams, func(c context.Context, n *atomic.Int64) error {
		return download(c, client, base, n)
	}); err != nil {
		return nil, fmt.Errorf("download: %w", err)
	}
	if d.UpBytes, d.UploadBps, err = measure(ctx, dur, maxUp, streams, func(c context.Context, n *atomic.Int64) error {
		return upload(c, client, base, n)
	}); err != nil {
		return nil, fmt.Errorf("upload: %w", err)
	}
	s.last, s.lastAt = &d, time.Now()
	return d, nil
}

// latency times a few empty requests on one connection: the fastest is the ping, the mean
// difference between neighbours the jitter. The first also opens the connection, so it
// doesn't count.
func latency(ctx context.Context, client *http.Client, base string) (ping, jitter float64, err error) {
	var ms []float64
	for i := 0; i < 6; i++ {
		start := time.Now()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/__down?bytes=0", nil)
		if err != nil {
			return 0, 0, err
		}
		res, err := client.Do(req)
		if err != nil {
			return 0, 0, err
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 1<<20))
		res.Body.Close()
		if res.StatusCode >= 400 {
			return 0, 0, fmt.Errorf("it answered HTTP %d", res.StatusCode)
		}
		if i > 0 {
			ms = append(ms, float64(time.Since(start).Microseconds())/1000)
		}
	}
	ping = ms[0]
	for i, v := range ms {
		ping = math.Min(ping, v)
		if i > 0 {
			jitter += math.Abs(v - ms[i-1])
		}
	}
	return round(ping), round(jitter / float64(len(ms)-1)), nil
}

func round(v float64) float64 { return math.Round(v*100) / 100 }

// measure runs `streams` copies of one until `dur` is over or `max` bytes have moved, and
// returns the bytes and the rate in bits per second.
func measure(ctx context.Context, dur time.Duration, max int64, streams int, one func(context.Context, *atomic.Int64) error) (int64, float64, error) {
	ctx, cancel := context.WithTimeout(ctx, dur)
	defer cancel()
	var n atomic.Int64
	var wg sync.WaitGroup
	errs := make(chan error, streams)
	start := time.Now()
	for i := 0; i < streams; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for ctx.Err() == nil {
				if err := one(ctx, &n); err != nil {
					if ctx.Err() == nil {
						errs <- err
					}
					return
				}
				if n.Load() >= max {
					cancel()
				}
			}
		}()
	}
	// The cap is also checked while a request is still running.
	done := make(chan struct{})
	go func() {
		defer close(done)
		t := time.NewTicker(20 * time.Millisecond)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				if n.Load() >= max {
					cancel()
					return
				}
			}
		}
	}()
	<-ctx.Done()
	elapsed := time.Since(start)
	total := n.Load()
	wg.Wait()
	<-done
	if total == 0 {
		select {
		case err := <-errs:
			return 0, 0, err
		default:
			return 0, 0, errors.New("no data moved")
		}
	}
	return total, math.Round(float64(total) * 8 / elapsed.Seconds()), nil
}

const (
	downChunk = 25 << 20
	upChunk   = 10 << 20
)

func download(ctx context.Context, client *http.Client, base string, n *atomic.Int64) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("%s/__down?bytes=%d", base, downChunk), nil)
	if err != nil {
		return err
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode >= 400 {
		return fmt.Errorf("the server answered HTTP %d", res.StatusCode)
	}
	buf := make([]byte, 64<<10)
	for {
		k, err := res.Body.Read(buf)
		n.Add(int64(k))
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

// noise is what gets uploaded: random once, then repeated (nothing on the way can shrink it).
var noise = sync.OnceValue(func() []byte {
	b := make([]byte, 64<<10)
	_, _ = rand.Read(b)
	return b
})

type countingBody struct {
	left int64
	n    *atomic.Int64
}

func (b *countingBody) Read(p []byte) (int, error) {
	if b.left <= 0 {
		return 0, io.EOF
	}
	src := noise()
	if int64(len(p)) > b.left {
		p = p[:b.left]
	}
	k := copy(p, src)
	b.left -= int64(k)
	b.n.Add(int64(k))
	return k, nil
}

func upload(ctx context.Context, client *http.Client, base string, n *atomic.Int64) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/__up", &countingBody{left: upChunk, n: n})
	if err != nil {
		return err
	}
	req.ContentLength = upChunk
	req.Header.Set("Content-Type", "application/octet-stream")
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 1<<20))
	res.Body.Close()
	if res.StatusCode >= 400 {
		return fmt.Errorf("the server answered HTTP %d", res.StatusCode)
	}
	return nil
}
