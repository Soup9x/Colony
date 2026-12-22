# Speed test

How fast is the internet connection, and has it changed? An agent measures download, upload,
ping and jitter on a schedule (every three hours unless you change it); this module keeps the
history.

- **Widgets:** _Speed test_ (the last run of one host) and _Speed test history_ (download
  and upload over 24 hours, 7 days or 30 days).
- **Device page → Speed test:** the last run and the last 7 days.

## Turning it on

The test runs on a host with a Colony agent, and only where you turn it on, on that host
(it can't be turned on from Colony):

```
sudo colony-agent settings --speedtest on
```

On Windows, in an administrator PowerShell:

```powershell
& "$env:ProgramFiles\Colony Agent\colony-agent.exe" settings --speedtest on
```

For the Docker image of the agent, start it with `-e COLONY_SPEEDTEST=1`. It needs an agent
with the `speedtest` collector (the agent that comes with this version of Colony, or later).

## When it runs

On the device's page, under **What this agent reads**, an admin can pause the test, change how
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
