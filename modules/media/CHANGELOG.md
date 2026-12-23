# Changelog

## 1.5.0

- **Watch history** has a card per play with its poster, who watched it on which device and
  whether they finished it, grouped by day. What is on now comes first, and today's plays, hours
  and people have a tile each. _Show posters_ turns the pictures off.

## 1.4.0

Needs a Colony with module API revision 9.

- **Now playing** shows the poster and artwork of what is on, who watches it on which device, how
  far along it is and how long is left.
- **Library** has a tile with an icon per kind and the posters of what was added last, where
  the widget has room for them.
- **Upcoming** groups by day and leads with the next one, with artwork.
- **Downloads** has posters and clearer progress. **Download client** shows its speeds as large
  tiles, with a small graph of the last 15 minutes while the widget is being watched.
- **Indexers** shows how many work as a ring, and names the failing ones first.
- Pictures from Plex, Jellyfin, Tautulli and Tracearr are fetched by Colony as small copies, so
  they show wherever the board is opened and no key reaches the browser. This includes the posters
  of **Most watched**, now also with Tautulli.
- _Show posters_ and _Show what was added last_ turn the pictures off per widget.

## 1.3.0

- New integration: **Tracearr**, which watches Plex, Jellyfin and Emby servers. It needs a public
  API key from Tracearr's settings.
- **Now playing** works with Tracearr too, with the streams of all its servers in one list.
- New widget **Watch history**: today's plays, hours and people, and what was watched last.
- New widget **Most watched**: the movies and shows watched most, who watches most and on which
  devices, over 7, 30 or 90 days. Works with Tracearr and Tautulli.
- New widget **Rule alerts**: who broke one of your Tracearr rules, those not acknowledged first.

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
