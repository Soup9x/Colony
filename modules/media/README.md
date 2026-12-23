# Media

Your media stack on the dashboard: what is playing, what comes out soon, what is
downloading, who asked for what, and whether the indexers work.

It reads, with one exception: the Indexers widget can have Prowlarr test its indexers. Nothing is
started, approved or deleted from Colony.

## Services

Add each one under **Admin → Integrations**, with its address and API key:

| Service                        | Where the key is                                                                   | Widgets                                                   |
| ------------------------------ | ---------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Plex                           | An item → ⋯ → Get Info → View XML: `X-Plex-Token` in the address                   | Now playing, Library                                      |
| Jellyfin                       | Dashboard → API Keys                                                               | Now playing, Library                                      |
| Tautulli                       | Settings → Web Interface → API key                                                 | Now playing, Most watched                                 |
| Tracearr                       | Settings → the public API section; it starts with `trr_pub_`                       | Now playing, Watch history, Most watched, Rule alerts     |
| Sonarr                         | Settings → General → API Key                                                       | Upcoming, Downloads, Missing and queued, Release calendar |
| Radarr                         | Settings → General → API Key                                                       | Upcoming, Downloads, Missing and queued, Release calendar |
| Prowlarr                       | Settings → General → API Key                                                       | Indexers                                                  |
| Seerr, Overseerr or Jellyseerr | Settings → General → API Key                                                       | Requests                                                  |
| qBittorrent                    | The WebUI's user name and password, or an API key (5.2 and newer: Options → WebUI) | Download client                                           |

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

Add a widget to a board and choose the integration in its settings. _Missing and queued_,
_Release calendar_, _Download client_, _Watch history_ and _Rule alerts_ show all the services
they can use until you choose one; the others need one widget per service.

- **Now playing** (Plex, Jellyfin, Tautulli, Tracearr): poster and artwork, title, who is
  watching on which player, how far along, how long is left, and whether the server is converting
  the video. _Show who is watching_ can be turned off, for boards other people see.
- **Watch history** (Tracearr): plays, hours and people today (in Colony's time zone), and the
  latest 20 plays per Tracearr as cards with their posters, by day. "Watched" is Tracearr's own count: 85% or more. _Show who watched_
  can be turned off, for boards other people see.
- **Most watched** (Tracearr, Tautulli): the ten movies, shows, people and devices with the most
  plays in the last 7, 30 or 90 days, in tabs or one of them. With Tracearr, Colony counts the
  history itself: the latest 1,000 plays of two minutes or more. _Show who watches most_ turns the
  people off, for boards other people see.
- **Rule alerts** (Tracearr): broken rules that nobody has acknowledged in Tracearr, among its
  latest 100, or the latest ones with the open ones first. _Show who it was_ can be turned off.
- **Library** (Plex, Jellyfin): the number of movies, series, episodes, artists and songs,
  and the posters of what was added last where the widget has room for them. Read at most
  every 10 minutes.
- **Upcoming** (Sonarr, Radarr): episodes by air time, movies by their next release date
  (digital, physical or cinema), for the next 1 to 60 days, the next one with its artwork.
- **Downloads** (Sonarr, Radarr): progress and time left, with the service's own message for
  downloads that are stuck.
- **Missing and queued** (Sonarr, Radarr): the first 20 missing items per service (movies by
  title, episodes with the latest first) and 20 downloads.
- **Release calendar** (Sonarr, Radarr): last month to three months ahead. A movie is there on
  each of its dates (cinema, digital, physical).
- **Download client** (qBittorrent): the latest 200 downloads, unfinished ones first, with a
  filter by state. The time left of a finished one is until it stops seeding. The graph covers the
  last 15 minutes, from when Colony started reading; it isn't stored.
- **Requests** (Seerr, Overseerr, Jellyseerr): the latest 20, those waiting for approval first,
  and the totals. _Show who asked_ can be turned off, for boards other people see.
- **Indexers** (Prowlarr): how many work, failing ones first; hover for queries, grabs and response time.
  Admins get **Test all**; what failed stays marked for an hour or until the next test.

### Posters

Your browser loads posters straight from TMDB and TheTVDB, and the pictures of people who asked
for something from where Seerr says they are, so those sites see your address. _Show posters_
turns that off per widget.

Pictures from Plex, Jellyfin, Tautulli and Tracearr (_Now playing_, _Library_, _Most watched_, _Watch history_) are
different: Colony fetches a small copy of each and keeps it in memory for up to 6 hours. So they
show wherever you open the board, and your token or API key stays with Colony. A picture over
90 KB, or one that takes too long, is left out and an icon shows instead.

## Limits

- No approving requests, pausing streams or downloads, or removing anything.
- Up to 50 upcoming items and 50 downloads per widget.
- After a refused password Colony leaves qBittorrent alone for 15 minutes, because qBittorrent
  blocks an address after a few failed sign-ins.
- Tracearr's streams can't be stopped from Colony. Acknowledge alerts in Tracearr.
- Neither Tracearr's public API nor Tautulli's rankings say from which place something was watched.
- Emby works through Tracearr only.
- Lidarr, Readarr, Bazarr and other download clients (SABnzbd, Transmission) are not
  included.
- The Plex token and API keys are stored encrypted by Colony and only sent to the address of
  their own integration.
