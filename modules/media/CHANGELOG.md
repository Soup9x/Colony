# Changelog

## 1.2.0

Needs a Colony with module API revision 8.

- New integration: **qBittorrent**, with a user name and password or an API key (5.2 and newer).
- New widget **Missing and queued**: what Sonarr and Radarr still miss and what they are
  downloading, in two tabs, with posters.
- New widget **Release calendar**: a month of episodes and movies; choose a day to see them.
- New widget **Download client**: qBittorrent's downloads with progress, time left, speed and
  ratio.
- These three show all your services at once, unless you choose one in the widget's settings.
- **Requests** now shows the latest requests with poster, status and who asked, those waiting
  for approval first. Choose "Only those waiting for approval" for the old list.
- **Indexers** has a **Test all** button for admins, which has Prowlarr test them. It's why this
  version asks for permission to offer actions.
- Overseerr is now called Seerr, its successor's name; Overseerr and Jellyseerr still work.
- Opening a board with many of these widgets no longer runs into Colony's request limit.

## 1.1.0

- "Accept a self-signed certificate" is replaced by **Certificate to trust**: paste the
  service's certificate, or that of the CA that signed it, and Colony checks it on every
  connection. The old setting turned the check off, so anything answering at that address
  could have collected your token or API key.
- **If you had it ticked,** that integration stops working until you edit it and paste the
  certificate. http:// addresses and certificates from a public CA need nothing.
- A refused certificate now says what's wrong with it and what to do.

## 1.0.0

- First version: integrations for Plex, Jellyfin, Tautulli, Sonarr, Radarr, Prowlarr and
  Overseerr (Jellyseerr), and the widgets Now playing, Library, Upcoming, Downloads,
  Requests and Indexers.
