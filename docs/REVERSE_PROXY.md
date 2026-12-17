# Running Colony behind a reverse proxy

Colony serves plain HTTP on one port (default `8080`). That's fine on a trusted LAN. To reach
it by name with HTTPS (`https://colony.example.lan`), put a reverse proxy in front of it.

## What the proxy must do

1. **Pass the original host and scheme.** Send `Host` (or `X-Forwarded-Host`) and
   `X-Forwarded-Proto`. Colony blocks state-changing requests whose `Origin` doesn't match the
   host it sees. It also marks the session cookie `Secure` only when the request was HTTPS.
2. **Allow WebSocket upgrades** on `/api/`. Live dashboard updates use them (from Phase 3).
3. **Not cache `/api/`.** Colony sends the right `Cache-Control` headers. Don't override them.

Then tell Colony to trust the proxy's `X-Forwarded-*` headers. In the install folder's `.env`:

```
COLONY_TRUST_PROXY=1
```

Apply it with `docker compose up -d`.

Only do this when Colony is reachable **only** through the proxy. Otherwise anyone can fake
these headers. If the proxy runs on the same Docker host, you can also stop publishing Colony's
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

## Agents (from Phase 5)

Agents connect to the same port as the web UI using their own TLS (mutual TLS with
certificates Colony issues). A proxy that terminates TLS would break that. Point agents at
Colony's own address and port, not at the proxy, or use TCP/TLS passthrough for them. Phase 5
will expand this section.
