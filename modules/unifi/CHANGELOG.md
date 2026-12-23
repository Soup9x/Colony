# Changelog

## 1.2.0

- **UniFi camera**: a new widget with live video from a UniFi Protect camera. It needs a UniFi
  console integration, and the first time it turns on that camera's RTSPS stream in Protect.
  Through Cloudflare, and in browsers that can't play the camera's format, it shows a new still
  picture every ten seconds instead.
- The UniFi console integration also accepts a recorder that has only UniFi Protect.
- **Needs attention** lists cameras that are offline.
- Needs a Colony with module API revision 14.

## 1.1.0

- **Needs attention** (the new widget) lists devices and controllers that are offline or have a problem.

## 1.0.0

- First version: integrations for a UniFi console on your network and for all your consoles
  through UniFi Site Manager (unifi.ui.com), and three widgets: **UniFi network**, **UniFi
  devices** and **UniFi clients**.
