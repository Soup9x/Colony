# Changelog

## 1.1.0

- Several organizations in one integration: Stratum's tokens each read one organization, so
  the token field now takes several tokens, separated by spaces or commas. Test connection
  says which organization each token reads.
- Each widget has an Organization setting: pick one (type to search the organizations the
  integration's tokens read), or leave it empty for all of them. With several, devices and
  sites are shown with their organization.
- A token that fails no longer blanks the widget: the other organizations are still shown,
  with a warning naming the token (by its last four characters).
- The Site setting is matched by Colony, so it also works across organizations.

## 1.0.0

- First release: a Stratum integration (address, read-only API token, and optionally a
  certificate to trust) and three widgets: Network (devices up, and which are down, failing
  or overdue), Network devices (status, uptime, ports or APs and clients, model) and Network
  sites.
