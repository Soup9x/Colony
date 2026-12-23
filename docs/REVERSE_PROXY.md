# Running Colony behind a reverse proxy

Colony serves plain HTTP on one port (default `8080`). That's fine on a trusted LAN. To reach
it by name with HTTPS (`https://colony.example.lan`), put a reverse proxy in front of it.

## What the proxy must do

1. **Pass the original host and scheme.** Send `Host` (or `X-Forwarded-Host`) and
   `X-Forwarded-Proto`. Colony blocks state-changing requests whose `Origin` doesn't match the
   host it sees. It also marks the session cookie `Secure` only when the request was HTTPS.
2. **Allow WebSocket upgrades** on `/api/` (live dashboard updates) and `/agent/` (agents
   behind the proxy, see [Agents](#agents)). Proxy the whole site, not just some paths.
3. **Not cache `/api/`.** Colony sends the right `Cache-Control` headers. Don't override them.

Then tell Colony to trust the proxy's `X-Forwarded-*` headers. The easy way: open Colony
through the proxy and go to **Admin → Sign-ins** or **Settings → Security and 2FA**. When the
proxy isn't trusted yet, Colony says so and offers to trust its address; you can also type an
address or a range there. It works at once. If the proxy is a container, its address can change
when it's recreated: trust its Docker network instead (e.g. `172.18.0.0/16`).

Or set it in the install folder's `.env` (both count):

```
COLONY_TRUST_PROXY=1
```

Apply it with `docker compose up -d`.

With `1`, whoever connects to Colony is taken for your proxy, and so are private addresses
behind it. A public address further along the chain is taken for the visitor. Name the proxies
if one of them has a public address.

Use `1` only when Colony is reachable **only** through the proxy. Otherwise anyone who
reaches its port directly can fake these headers (and so the address that sign-in rate limits
and the activity log go by). When the port stays reachable, name the proxy instead: its
address, or a network in CIDR form, comma-separated for several. Then the headers count only
when the request comes from there:

```
COLONY_TRUST_PROXY=172.18.0.0/16
```

If the proxy runs on the same Docker host, you can also stop publishing Colony's
port to the network. In `docker-compose.yml`, change the port to `127.0.0.1:8080:8080`, or put
the proxy on the same Docker network and remove `ports:`.

## Caddy

```
colony.example.lan {
	reverse_proxy 127.0.0.1:8080
}
```

Caddy sets the forwarded headers and handles WebSockets by default.

## nginx

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name colony.example.lan;
    # ssl_certificate / ssl_certificate_key ...

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 1h;
    }
}

# in the http {} block:
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}
```

## Traefik (Docker labels)

Add to the `colony` service in `docker-compose.yml` (Traefik on the same Docker network):

```yaml
labels:
  - traefik.enable=true
  - traefik.http.routers.colony.rule=Host(`colony.example.lan`)
  - traefik.http.routers.colony.entrypoints=websecure
  - traefik.http.routers.colony.tls=true
  - traefik.http.services.colony.loadbalancer.server.port=8080
```

## Checking it

- Open `https://colony.example.lan` and sign in. If you see _"Blocked a cross-site request"_,
  the proxy isn't passing the original host. Check `Host`/`X-Forwarded-Host` and
  `COLONY_TRUST_PROXY`.
- In the browser's dev tools, the `colony_sid` cookie should be marked `Secure`.

## Nginx Proxy Manager

Add a Proxy Host: your domain, scheme `http`, forward hostname/IP and port of Colony (`8080`),
and turn on **Websockets Support**. On the SSL tab pick or request a certificate and turn on
**Force SSL**. NPM passes the host and forwarded headers by default.

## Cloudflare Tunnel

Point a public hostname at `http://<colony-host>:8080` (or `http://colony:8080` when
`cloudflared` runs on Colony's Docker network). WebSockets work through tunnels without extra
settings. `cloudflared` connects from inside your network, so until Colony trusts it, every
visitor has the same address in the sign-in log, and one person's wrong passwords lock out the
others. Open Colony through the tunnel and use the **Trust** button in **Admin → Sign-ins**. When
`cloudflared` runs on the Docker host itself, the address is usually the Docker network's gateway
(e.g. `172.18.0.1`).

Agents work through the tunnel too, for hosts that can't reach the LAN address (on a VPN, or
somewhere else): pick the public https address in the install dialog. If the Colony server's
own DNS doesn't know the public name, the dialog warns, but the command still works on a host
that can resolve it.

To also let people sign in to Colony with Cloudflare Access, see
[SIGN_IN.md](SIGN_IN.md#cloudflare-access).

If you protect the hostname with Cloudflare Access, agents can't sign in to it, so let `/agent/`
through: edit the Access application, **Destinations** → **Manage public paths**, add
`/agent/*`, apply and save. (A separate Access application for `colony.example.com/agent` with a
Bypass policy does the same.) Agents authenticate themselves with their own credential. Agents
already connected through that address lose their connection until you do this.

Cloudflare's **Bot Fight Mode** and **Browser Integrity Check** can block agents. The agent and
the installer say what they are in their `User-Agent`, which satisfies the second. If Cloudflare
still stops an agent, its log says that something in front of Colony answered: look under
Security → Analytics → Events. Bot Fight Mode can't be skipped for one path; it can only be
turned off, or skipped for an IP address with an IP Access rule.

## Agents

Agents connect to Colony over TLS in one of two ways, depending on the address you pick in
the install dialog (**Address agents connect to**). Every command carries the fingerprint of
Colony's own certificate, and the agent accepts either that certificate or one the host
trusts for the server's name:

- **You opened Colony over plain HTTP** (`http://colony.lan:8080`): the agent connects with TLS
  to that same host and port. Colony answers TLS there itself with its own self-signed
  certificate, which the agent pins. The proxy isn't involved, so the host needs to reach
  Colony's port directly.
- **You opened Colony over HTTPS through the proxy** (`https://colony.example.lan`): the agent
  connects to the proxy and checks its certificate the normal way (it must be valid, e.g. from
  Let's Encrypt or a CA the host trusts). The proxy forwards `/agent/` to Colony like any other
  path, including the WebSocket upgrade on `/agent/connect`. The fingerprint doesn't match
  the proxy's certificate; the normal check passes instead.

Pick whichever address the host you're installing on can reach. You can mix them: generate the
command for LAN hosts from the LAN address and for remote hosts from the public one.

A proxy with a self-signed or otherwise untrusted certificate is refused: it is neither
Colony's certificate nor trusted by the host. Use the LAN address for such hosts. The dialog
checks the address you pick and warns when it doesn't resolve or respond from the Colony
server.

Agents keep one WebSocket open and send a ping every 30 seconds, so idle timeouts of a minute
or more are fine.
