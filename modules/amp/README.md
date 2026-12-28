# AMP game servers

The game servers you run with [AMP](https://cubecoders.com/AMP) by CubeCoders: which ones are on,
who is playing, and start, stop and restart.

## Widgets

- **Game servers**: a card for each server with the game's artwork, how many people are playing and
  who. It can leave out stopped servers and the names, and put the busiest first.
- **One game server**: one of them.

Click a server for its details: players, the address to join, how long it has been up, processor
and memory use. Admins can start, stop and restart it there, after confirming. Colony says how many
people a stop would disconnect.

**Needs attention** lists servers that failed or wait for an answer in AMP, and machines the panel
can't reach.

## Setting up

Colony signs in to AMP as a user. Make one for it, so that you can see and limit what it does. Do
this in AMP as an administrator, on the panel that lists your servers (AMP calls it ADS):

1. Under **Configuration → Role Management**, make a role, such as `Colony`. In its permissions,
   under **All Instances**, allow **Manage** for the panel itself and for each server Colony should
   show, and **Start** for each server it may start.
2. Under **Configuration → User Management**, make a user, such as `colony`, with that role. Turn
   off **Require Password Change** and **Password Expires**, and leave two-factor sign-in off:
   Colony can't type a code.
3. Open each server (**Manage**), go to its own **Configuration → Role Management**, and choose the
   same role. Under **AMP Core → App Management**, allow **Start Application**, **Stop
   Application** and **Restart Application**. Skip this if Colony should only look.

The names may differ a little between versions of AMP.

Then, in Colony, open **Admin → Integrations**, add **AMP**, and fill in:

- **Address**: where you open AMP, such as `http://192.168.1.40:8080`.
- **User name** and **Password**: of the user you made.
- **Address players use** (optional): what your friends type to join, without a port, such as
  `play.example.com`. The details then show it with each server's port. Without it, they show the
  panel's own address.
- **Certificate to trust**: only for `https://` with a certificate you made yourself.

## Good to know

- In Admin → Automations, Colony can start, stop or restart a server by itself, such as when it fails.
- On an address with `http://` the password crosses your network unencrypted, as it does when you
  sign in to AMP there yourself.
- AMP blocks an address after a few wrong passwords. When AMP refuses Colony, it waits 10 minutes
  before it tries the same password again. A corrected password is tried at once.
- How many people are playing comes with the list of servers. Their names come from each server
  itself, so they are missing when the role may not manage it, and for games that don't tell AMP.
- **Stop** ends the game, not AMP's own process for the server. If that isn't running either,
  **Start** starts both, which can take half a minute.
- A single AMP server without a panel (ADS) isn't supported.
- Nothing is stored except the servers' names, for the search box in the widget settings.
