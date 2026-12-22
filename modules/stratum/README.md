# Stratum

Your network from [Stratum](https://github.com/smontgomery-dev/stratum) on the Colony
dashboard: switches, firewalls and wireless controllers, which are down or overdue, uptime,
ports and clients, per site.

It reads Stratum's read-only API (`/api/v1`) with a token that can't change anything. Colony
stores nothing from it; each widget asks Stratum when it refreshes.

## Widgets

- **Network**: devices up, down, overdue and waiting, and a list of the ones with a problem
  (why, and when each last answered).
- **Network devices**: every device with its status, uptime, ports up (or access points and
  clients for a controller), model and release.
- **Network sites**: each site with its devices up and any problems.

The Network and Network devices widgets can be limited to one site.

## Setting it up

1. **In Stratum**, under Settings › API access › Read-only API tokens, create a token for the
   organization (or one site). Copy it: it's shown once.
2. **Make Stratum reachable from the Colony server.** Stratum listens only on its own machine.
   Put a TLS reverse proxy in front of it as Stratum's `docs/read-api.md` describes (Caddy or
   nginx).
3. **In Colony**, under Admin → Integrations, add a Stratum integration with Stratum's address
   (`https://stratum.home.lan`) and the token, then **Test connection**.
4. Add the widgets to a board and choose the integration.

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
