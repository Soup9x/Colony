# Changelog

## 1.3.0

- **Needs attention** (the new widget) lists devices that don't answer Stratum, weren't read lately or only in part.

## 1.2.0

- **Switch ports**: one switch drawn like its front panel, with a list of the ports in use
  (description, speed, VLAN) and faults first. Type to pick the switch; without a choice it
  shows the device with the most ports.
- **Wi-Fi**: how many devices are on Wi-Fi, how many access points have joined, and both for
  each controller.
- **Recently restarted**: what restarted in the last day, week or month, on a timeline.
- **Firmware and inventory**: devices by model and release, models on more than one release,
  and serial numbers (which can be turned off).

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
