# UniFi

Your UniFi network on the Colony dashboard: what is offline, how many clients are connected,
internet traffic, firmware updates, and who is on the network. Colony only reads; it changes
nothing in UniFi.

## Widgets

- **UniFi network**: devices up and offline, clients by Wi-Fi, wired and VPN, internet traffic
  now, and the devices with a problem. With several controllers, a line for each.
- **UniFi devices**: every gateway, switch and access point with its status, uptime, CPU,
  memory, traffic, model and firmware, and whether an update is available.
- **UniFi clients**: who is connected, since when and with which address. It can show only
  Wi-Fi, wired, VPN or guests.

Each can be limited to one controller or site in its settings.

## Setting it up

There are two ways to connect, under **Admin → Integrations**:

| Integration            | Reads                                                     | Needs                                                   |
| ---------------------- | --------------------------------------------------------- | ------------------------------------------------------- |
| **UniFi Site Manager** | Every controller of your UI account, through unifi.ui.com | An API key from unifi.ui.com. Goes through the internet |
| **UniFi console**      | One controller, directly over your own network            | Its address, a key made on it, and its certificate      |

Site Manager is the least work. With UniFi console nothing leaves your network, and it keeps
working when the internet is down. For several controllers without the cloud, add a UniFi
console integration for each.

### UniFi Site Manager

Sign in at [unifi.ui.com](https://unifi.ui.com), open **API** (or **Settings → API Keys**),
create a key and paste it in Colony.

A controller shows its full details when it runs UniFi OS 5.0.3 or later and the key belongs to
its owner. For others Colony shows what Site Manager knows: devices and the number of clients,
but not load, traffic or who is connected. The widget then says "Shows less" and why.

### UniFi console

1. On the controller, open **UniFi Network → Integrations** and create an API key. (The page may
   be under Settings or Control Plane, depending on the version.) A controller without it is too
   old: update UniFi Network.
2. In Colony, add the controller's address (`https://unifi.home.lan`; UniFi OS Server uses port 11443) and the key.
3. Add its certificate, below.

### The certificate of a UniFi console

Controllers come with a self-signed certificate, and Colony always checks certificates; there is
no way to turn that off. From a machine you trust, see the certificate and the names it is for:

```sh
openssl s_client -connect 192.168.1.1:443 </dev/null 2>/dev/null \
  | openssl x509 -ext subjectAltName -outform PEM
```

Paste the part from `-----BEGIN CERTIFICATE-----` to `-----END CERTIFICATE-----` under
**Certificate to trust**.

The address in Colony must be one of the names in the certificate. That is often not the
controller's IP address. Then either:

- make a DNS record on your network with the certificate's name, pointing to the controller, and
  use that name in Colony; or
- give the controller a certificate for the address you use, or put a reverse proxy with one in
  front of it; or
- use UniFi Site Manager, which needs no certificate.

## Good to know

- On a public board, the clients widget shows the names of your devices to anyone who opens it.
  Turn off **Show IP addresses** to leave the addresses out.
- Uptime, load and traffic are read for 25 devices at a time, so a large network fills in over a
  few minutes.
- Limits: 10 sites per controller, 10 controllers read in detail per Site Manager key, and 1000
  clients per site by name (more are only counted).
- A self-hosted UniFi Network application without UniFi OS may not offer API keys. Then this
  module can't read it.
- If you already use Stratum with your UniFi controller, its module shows access points and the
  number of clients too. This one doesn't need Stratum, and adds the clients by name, internet
  traffic and firmware updates.
