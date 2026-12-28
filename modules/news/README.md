# News

The latest headlines from the sites you choose, newest first, in one widget. Click a headline to
read the story on its site.

## Setting it up

1. Edit a board, choose **Add widget** and pick **News**.
2. In its settings, enter your sites under **Sites**, one address per line, starting with
   `https://`. For example:

   ```
   https://arstechnica.com
   https://www.reddit.com/r/homelab/.rss
   https://github.com/home-assistant/core/releases.atom
   ```

A site's own address is often enough, as most sites say where their feed is. If Colony finds none,
or the feed is at another address, the widget says so: look for "RSS" on the site and enter that
address. Blogs, subreddits, YouTube channels and the releases of a GitHub project have feeds too.

## Settings

- **Layout**: cards with pictures, or a compact list.
- **Headlines per site** keeps a site that posts all day from filling the list, and
  **Headlines in all** limits the whole.
- **Hide headlines with these words**: a word or phrase per line. Only whole words count.

The buttons above the headlines show one site at a time.

## Good to know

- Each site is asked at most once in 10 minutes, and only while a board shows the widget.
- Colony opens the addresses you enter and nothing else, except where such a site redirects it.
  That is why a feed at another address has to be entered itself.
- Pictures load in your browser straight from the sites, without telling them which page you are on.
- Sites that need a sign-in, or turn away programs, can't be read.
- A signed-out visitor of a public board sees the headlines and the names of the sites, not the
  addresses you entered.
- It reads RSS, Atom and JSON Feed. Up to 20 sites per widget, and the 50 newest items of each.

Essentials has a simpler **RSS feed** widget for a single feed.
