# Speed test

How fast is the internet connection, and has it changed? An agent measures download, upload,
ping and jitter on a schedule (every three hours unless you change it); this module keeps the
history.

- **Widgets:** _Speed test_ (the last run of one host) and _Speed test history_ (download
  and upload over 24 hours, 7 days or 30 days).
- **Device page → Speed test:** the last run and the last 7 days.

## Turning it on

The test is off until you turn it on for a host that has a Colony agent: open the device's page
and use **Turn on** next to **Internet speed**, under **What this agent reads**.

A host can refuse it, whatever Colony asks: `sudo colony-agent settings --speedtest off` there
(`auto` leaves it to Colony again), or `-e COLONY_SPEEDTEST=0` for the Docker agent. Colony
1.0.0 and older agents can't turn it on; run `sudo colony-agent settings --speedtest on` on the
host instead (Windows: `& "$env:ProgramFiles\Colony Agent\colony-agent.exe" settings --speedtest on`
in an administrator PowerShell; Docker agent: `-e COLONY_SPEEDTEST=1`).

## When it runs

On the device's page, under **What this agent reads**, an admin can turn the test on or off, change how
often it runs (every hour to every 7 days), or pick times of day instead. This needs a Colony
newer than 1.0.0; before that it always runs every three hours.

**It uses real data.** A run downloads for up to 8 seconds or 250 MB and uploads for up to
8 seconds or 100 MB, whichever comes first, on four connections. That is at most 350 MB a
run, or 2.8 GB a day on a fast line at every three hours; think twice on a metered one. The agent tests against
Cloudflare's public speed test (`speed.cloudflare.com`); set `COLONY_SPEEDTEST_URL` in the
agent's environment to use another server with the same two endpoints (`GET /__down?bytes=N`
and `POST /__up`).

The numbers are what that host can reach: a host on Wi-Fi or behind a slow switch measures
that, not the line.

**Alerts:** every run is recorded as `speedtest.down` and `speedtest.up` (Mbit/s),
`speedtest.ping` and `speedtest.jitter` (ms) for the host's device; any metric rule in
Admin → Alerts can use them (for example "download below 100 for 2 runs").
