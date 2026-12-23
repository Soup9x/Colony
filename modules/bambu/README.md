# Bambu Lab

Your Bambu Lab 3D printers on the Colony dashboard: how far the print is, when it's done, what it's
printing with, and the camera. Colony talks to the printer on your own network, without Bambu Lab's
cloud, and only reads: it can't start, pause or stop anything.

## Widgets

- **3D printer**: progress, time left, layer, temperatures and the spools in the AMS, with a small
  drawing that grows in the color of your filament. Without a printer chosen, it shows all of them.
- **3D printer camera**: what the printer's camera sees, with the progress in the corner.

**Needs attention** lists paused and failed prints and what the printer complains about. Under
**Alerts** you can make a rule for a print that finished, failed or was paused.

## Models

| Models                               | Camera                                    |
| ------------------------------------ | ----------------------------------------- |
| A1, A1 mini, A2L, P1P, P1S           | A new picture every 2 seconds             |
| P2S, P3C, X1, X1 Carbon, X1E, X2D    | Live video, once it's on (see below)      |
| H2S, H2D, H2D Pro, H2C, H3C          | Live video, once it's on (see below)      |

Colony recognizes the model by its serial number. One it doesn't know yet is read all the same and
shown as "Bambu Lab printer". A P1P has a camera only if you added one.

## Setting it up

1. On the printer's screen, open the network settings and note the **IP address** and the **access
   code**. The **serial number** is in the device settings, in Bambu Studio and on the label.
2. In your router, give the printer a fixed address, so that it stays the same.
3. In Colony, under **Admin → Integrations**, add **Bambu Lab printer** with those three.
4. Edit a board and add the widgets.

**LAN Only mode** and **Developer Mode** can stay off: the cloud and Bambu Handy keep working. For
live video on the P2S, P3C, X and H series, turn on **LAN Only Liveview** in the printer's settings.
That is another switch than LAN Only mode. On an A1, video has to be on under **Camera Options**.

Colony has to reach the printer on ports 8883 (status), 6000 (pictures) and 322 (video). That
matters when the printer is on a network of its own, for smart devices.

## When it doesn't connect

- **It refused the access code**: the printer makes a new code when you turn LAN Only mode on or
  off. Copy the current one.
- **Another serial number**: the address belongs to another printer, or the number has a typo.
- **Colony doesn't know who signed the certificate**: the module knows Bambu Lab's own certificates,
  and a newer printer may come with another. Check first that the address really is your printer's.
  Then, on a computer in the same network, run this with the printer's address:

  ```
  openssl s_client -connect 192.168.1.60:8883 -showcerts </dev/null
  ```

  Copy the first block, from `-----BEGIN CERTIFICATE-----` to `-----END CERTIFICATE-----`, into
  **Certificate to trust**.

## Good to know

- A printer that is switched off shows as **Off** and isn't an outage.
- The access code allows full control of the printer on your network. Colony keeps it encrypted and
  never sends it to the browser.
- Visitors of a public board see the camera only if you allow it in the widget's settings.
- Through a Cloudflare address, the camera shows a picture every 10 seconds at most, or none for the
  models with live video: Cloudflare's terms don't allow video there.
- What is left on a spool is known only for Bambu Lab's own spools, which have a tag.
- The camera is only connected while somebody looks at it.
