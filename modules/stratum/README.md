# Stratum

Your network from [Stratum](https://github.com/smontgomery-dev/stratum) on the Colony
dashboard: switches, firewalls and wireless controllers, which are down or overdue, uptime,
ports and clients, per site.

It reads Stratum's read-only API (`/api/v1`) with a token that can't change anything. Each
widget asks Stratum when it refreshes. Colony keeps only the names of organizations and
switches, for the choices in the widget settings.

## Widgets

- **Network**: devices up, down, overdue and waiting, and a list of the ones with a problem
  (why, and when each last answered).
- **Network devices**: every device with its status, uptime, ports up (or access points and
  clients for a controller), model and release.
- **Network sites**: each site with its devices up and any problems.
- **Switch ports**: one switch or firewall drawn like its front panel, and a list of its
  ports with description, speed and VLAN. Without a choice it shows the device with the most
  ports. Ports are drawn in banks of twelve, not as the exact model has them.
- **Wi-Fi**: devices on Wi-Fi and access points joined, in total and for each controller.
- **Recently restarted**: what restarted in the last day, week or month. Stratum knows each
  device's last restart only, and Dell OS10, ArubaOS-Switch and ArubaOS 8 don't report uptime.
- **Firmware and inventory**: devices by model and firmware release, with serial numbers.
  Unfold a model for its devices. Turn off **Show serial numbers** on a public board.

While a device doesn't answer, Stratum has no ports, model, firmware or clients for it; the
widgets say so instead of showing old values.

Every widget can show one organization or all of them (the Organization setting: type to
pick one, or leave it empty). All but Network sites can also be
limited to one site.

## Setting it up

1. **In Stratum**, under Settings › API access › Read-only API tokens, create a token for each
   organization you want on the dashboard (or for one site). Copy each: it's shown once.
2. **Make Stratum reachable from the Colony server.** Stratum listens only on its own machine.
   Put a TLS reverse proxy in front of it as Stratum's `docs/read-api.md` describes (Caddy or
   nginx).
3. **In Colony**, under Admin → Integrations, add a Stratum integration with Stratum's address
   (`https://stratum.home.lan`) and the tokens, separated by spaces or commas, then **Test
   connection**: it lists the organization each token reads.
4. Add the widgets to a board, choose the integration and, if you like, an organization.

### Several organizations

A Stratum token reads one organization, so one integration holds a token for each. To add
an organization later, edit the integration and paste **all** its tokens again (the field is
secret: Colony never shows the saved ones, and what you type replaces them). Until a widget
has shown the integration once, the Organization list may not know its organizations yet;
you can also type the name.

If one token stops working (revoked or expired), the widgets keep showing the other
organizations and say which token failed, by its last four characters, as Stratum's token
list shows them.

### Certificates

Colony always checks Stratum's certificate. There is no way to turn that off.

- A certificate from a public CA (Let's Encrypt and the like) works as it is.
- For Caddy's `tls internal` or your own CA, paste the CA certificate under **Certificate to
  trust**. For Caddy that's `root.crt` in Caddy's data folder, under
  `pki/authorities/local/` (`/data/caddy/pki/authorities/local/root.crt` in the official
  Docker image). It's valid for ten years, so Caddy's short-lived certificates keep working.
- For a self-signed certificate, paste that certificate.

The address must be a name the certificate was made for.

## Troubleshooting

- **"Stratum refused the token"**: it was revoked or has expired. Create a new one.
- **"turning Colony away for a minute"**: Stratum blocks an address for a minute after
  repeated wrong tokens. Fix the token and wait.
- **"Nothing answers at that address"**: the reverse proxy isn't running, or Stratum is only
  listening on its own machine.
