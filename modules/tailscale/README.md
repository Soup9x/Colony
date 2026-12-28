# Tailscale

Your Tailscale network on the Colony dashboard: which machines are online, whose key is about to
expire, and which networks and exit nodes they share. Colony only reads; it changes nothing at
Tailscale.

## Widgets

- **Tailscale**: how many machines are online, one dot for each, with what needs a look, the
  networks and exit nodes in reach, updates, and the next key to expire.
- **Tailscale machines**: every machine with its address, whether it's online and when it was last
  seen, the nearest of Tailscale's relays with its delay, and tags. Marks show exit nodes, shared
  networks, updates, and machines for which direct connections are hard. Owners are off at first.
- **Tailscale routes**: each network you can reach through Tailscale with the machines it goes
  through, the exit nodes, and what waits for your approval.
- **Tailscale changes**: who changed what in the last 30 days: machines, routes, keys, people and
  access rules. It tells that the access rules changed, not what they say.
- **Tailscale auth keys**: the keys that let new machines join, and when each one expires.

## Setting it up

1. Open [Trust credentials](https://console.tailscale.com/admin/settings/trust-credentials) in
   Tailscale's admin console and choose **Credential → OAuth**.
2. Choose **Read** for these, and leave everything else off:

   | Permission           | Scope                     | For                                 |
   | -------------------- | ------------------------- | ----------------------------------- |
   | Devices · Core       | `devices:core:read`       | Everything about machines; required |
   | Keys · Auth Keys     | `auth_keys:read`          | Auth keys and when they expire      |
   | Logs · Configuration | `logs:configuration:read` | Who changed what                    |

   Without one of the last two, Colony leaves that part out and says so.

3. Choose **Generate credential**. Tailscale shows the secret only once.
4. In Colony, open **Admin → Integrations**, add **Tailscale**, and paste the client ID and the
   client secret.

Connected before version 1.1? Make a new credential with all three, and put its client ID and secret
in the same integration with **Edit**. Your widgets stay as they are.

The Colony server doesn't have to be in your Tailscale network: it asks Tailscale's own API.

## When it warns

**Needs attention** lists:

| What                                                 | How bad  |
| ---------------------------------------------------- | -------- |
| A machine that should always be online isn't         | Critical |
| The key of such a machine has expired                | Critical |
| The key of another machine has expired               | Warning  |
| A key expires within 14 days                         | Warning  |
| A machine waits for approval                         | Warning  |
| A reusable auth key is about to expire, or has       | Warning  |
| A network or exit node is offered, but not approved  | Warning  |
| A machine isn't signed for tailnet lock              | Warning  |
| Several machines use the same identity (a copied VM) | Warning  |

Phones and laptops come and go, so only machines that look like servers should "always be online":
those with a tag, with key expiry turned off, or that share a network or an exit node. Change that
with **Warn when these go offline** in the integration. A machine nobody used for 30 days doesn't
warn about its key. An auth key for a single machine never warns, and one with a short life only in
the last third of it.

To get a message as well, add a rule under **Admin → Alerts** on the status of this module. Colony
checks every five minutes, also when no board is open.

## Good to know

- "Online" means connected to Tailscale. It doesn't say that the services on the machine work: use
  Pulse or an Apps tile for that. A connection that drops for less than three minutes doesn't count.
- On a public board, visitors see the names of your machines, and the networks they share in the
  routes widget. Turn off **Show Tailscale addresses** in the machines widget to leave those out.
- The changes widget names the people who made each change. Turn off **Show who did it** before you put
  it on a public board.
- Machines shared with you from another network are in the list, but never warn.
