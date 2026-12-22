# Media

Your media stack on the dashboard: what is playing, what comes out soon, what is
downloading, who asked for what, and whether the indexers work.

It only reads. Nothing is started, approved or deleted from Colony.

## Services

Add each one under **Admin → Integrations**, with its address and API key:

| Service                 | Where the key is                                                 | Widgets              |
| ----------------------- | ---------------------------------------------------------------- | -------------------- |
| Plex                    | An item → ⋯ → Get Info → View XML: `X-Plex-Token` in the address | Now playing, Library |
| Jellyfin                | Dashboard → API Keys                                             | Now playing, Library |
| Tautulli                | Settings → Web Interface → API key                               | Now playing          |
| Sonarr                  | Settings → General → API Key                                     | Upcoming, Downloads  |
| Radarr                  | Settings → General → API Key                                     | Upcoming, Downloads  |
| Prowlarr                | Settings → General → API Key                                     | Indexers             |
| Overseerr or Jellyseerr | Settings → General → API Key                                     | Requests             |

The address is where the Colony server reaches the service (for example
`http://192.168.1.20:8989`); a URL base (`/sonarr`) is fine. "Test connection" shows the server's
name and version, and tells you when the address belongs to a different app.

### https with a certificate of your own

Colony always checks the certificate; there is no way to turn that off. For one that isn't
from a public CA, paste it (PEM) under **Certificate to trust**: the certificate of the CA
that signed it, or the service's own self-signed certificate. To see the certificate a service
uses, from a machine you trust:

```sh
openssl s_client -connect 192.168.1.20:8920 -showcerts </dev/null
```

The certificate must name the address you use (`192.168.1.20` or `jellyfin.home.lan`); if it
doesn't, make one that does, or use a reverse proxy such as Caddy.

## Widgets

Add a widget to a board and choose the integration in its settings. Use one widget per
service: two _Upcoming_ widgets for Sonarr and Radarr, for example.

- **Now playing** (Plex, Jellyfin, Tautulli): title, who is watching on which player, how far
  along, and whether the server is converting the video. _Show who is watching_ can be turned
  off, for boards other people see.
- **Library** (Plex, Jellyfin): the number of movies, series, episodes, artists and songs.
  Counted at most every 10 minutes.
- **Upcoming** (Sonarr, Radarr): episodes by air time, movies by their next release date
  (digital, physical or cinema), for the next 1 to 60 days.
- **Downloads** (Sonarr, Radarr): progress and time left, with the service's own message for
  downloads that are stuck.
- **Requests** (Overseerr, Jellyseerr): requests waiting for approval, and the totals.
- **Indexers** (Prowlarr): failing ones first, with queries, grabs and response time.

## Limits

- Read-only: no approving requests, pausing streams or removing downloads.
- Up to 50 upcoming items and 50 downloads per widget, 10 waiting requests.
- Lidarr, Readarr, Emby, Bazarr and download clients (qBittorrent, SABnzbd) are not included.
- The Plex token and API keys are stored encrypted by Colony and only sent to the address of
  their own integration.
