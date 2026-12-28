# Changelog

## 1.1.0

- **Tailscale changes**: who changed what in your network in the last 30 days.
- **Tailscale auth keys**: the keys new machines join with, and when they end. **Needs attention**
  warns before a reusable one expires.
- **Tailscale machines** also shows the nearest relay with its delay, tags, and a mark when direct
  connections are hard. Owners can be shown too.
- The first two need more read permissions on the credential. Without them, the rest works as before.

## 1.0.0

- First version: an integration for a Tailscale network and three widgets, **Tailscale**,
  **Tailscale machines** and **Tailscale routes**. **Needs attention** lists machines that should be
  online and aren't, keys about to expire, and what waits for your approval.
