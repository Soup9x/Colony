# UniFi

Your UniFi network on the Colony dashboard: what is offline, how many clients are connected,
internet traffic, firmware updates, who is on the network, and live video from your cameras.
Colony only reads, with one exception: to show a camera live, it turns on that camera's RTSPS
stream in UniFi Protect.

## Widgets

- **UniFi network**: devices up and offline, clients by Wi-Fi, wired and VPN, internet traffic
  now, and the devices with a problem. With several controllers, a line for each.
- **UniFi devices**: every gateway, switch and access point with its status, uptime, CPU,
  memory, traffic, model and firmware, and whether an update is available.
- **UniFi clients**: who is connected, since when and with which address. It can show only
  Wi-Fi, wired, VPN or guests.

- **UniFi camera**: live video from one UniFi Protect camera, without sound. See
  [Cameras](#cameras).

The first three can be limited to one controller or site in their settings.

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

   A Network Video Recorder has no UniFi Network. Sign in at its own address as an administrator
   and open **UniFi Protect → Integrations** (`https://<address>/protect/integrations/`), or
   **Settings → Control Plane → Integrations**, depending on the version.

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

## Cameras

The camera widget needs a **UniFi console** integration for the console that runs UniFi Protect
(a Dream Machine, a Cloud Key, a Network Video Recorder). UniFi Site Manager can't be used: the
video goes from the console to Colony over your own network. Choose the camera and the quality in
the widget's settings; empty, it shows the first camera.

- **What it uses.** Colony takes the camera's RTSPS stream (port 7441 of the console) and passes
  it on without converting it, so it costs little processing. A camera is opened once however many
  people watch, and only while someone does. The API key must be allowed to change cameras in
  Protect the first time, to turn the stream on; or turn on Secure RTSPS yourself, in Protect
  under the camera's settings.
- **The certificate.** Port 7441 may use another certificate than the console's web page. Then the
  widget says so. Get it like the other one, with `-connect 192.168.1.1:7441`, and paste it below
  the first under **Certificate to trust**. It has to be for the address in the integration too.
- **Away from home.** Cloudflare's terms don't allow live video through its proxy or a tunnel to a
  public hostname, except on Enterprise plans. When Colony is opened that way, the widget shows a
  new still picture every ten seconds instead. Through a VPN (WireGuard, Teleport, Tailscale) the
  video is live.
- **The format.** Cameras send H.264 or, with enhanced encoding on, H.265, which not every browser
  can play. Where it can't, you get still pictures too. For live video there, set the camera to
  standard encoding in Protect.
- **Public boards.** People who aren't signed in don't see the camera, unless you turn on **Also on
  public boards** in the widget's settings. Then anyone who can open the board does.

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
