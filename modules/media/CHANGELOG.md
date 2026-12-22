# Changelog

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
