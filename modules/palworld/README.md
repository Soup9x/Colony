# Palworld

A look inside your Palworld server, through the REST API that comes with it.

## Widgets

- **Palworld server**: its frame rate and whether that is smooth, how many people are playing, the
  day in the game, bases and how long it has been up. **Details** shows the last 24 hours and the
  world's settings, such as the experience and catch rates.
- **Palworld players**: who is playing, with their level, ping, number of buildings and where they
  are on the game's map.

Admins also get two buttons: **Announce** shows a message to everyone in the game, and **Save**
saves the world.

## Setting up

Palworld's REST API is off at first. Turn it on in the server's settings (`PalWorldSettings.ini`):

- `RESTAPIEnabled=True`
- `RESTAPIPort=8212`
- `AdminPassword="…"`: a password of your own. Without one, the API lets nobody in.

Restart the server. Then, in Colony, open **Admin → Integrations**, add **Palworld**, and fill in:

- **Address**: the server's address on your network with that port, such as
  `http://192.168.1.40:8212`.
- **Admin password**: the one above.

### With AMP

AMP writes the settings file itself, so change them in AMP, not in the file:

1. Open the Palworld server in AMP and go to **Configuration**. Set the admin password there. If
   there is no switch for the REST API, put `RESTAPIEnabled=True` and `RESTAPIPort=8212` in the box
   for custom settings.
2. If AMP runs the server in a container, or manages its firewall, add the port to the instance too:
   in the panel's list of servers, edit its ports (the pencil) and add 8212, TCP.
3. Restart the server.

The names may differ a little between versions of AMP.

## Good to know

- **Don't open this port to the internet.** The admin password crosses the network unencrypted, and
  whoever has it can stop the server. Colony only needs to reach it from its own machine.
- The frame rate is how often the server works out the world each second. It aims for about 60. From
  40 up, Colony calls it smooth; below 20 people notice it lagging.
- Colony takes a reading every 5 minutes, and every minute while a board shows the server. The frame
  rate and the number of players are metrics, `palworld.fps` and `palworld.players`, so an alert rule
  can watch them.
- Everyone who can open the board sees what the widgets show. The players widget can leave out where
  people are. Their IP addresses and account IDs never leave Colony's backend.
- Places on the map are worked out from the server's own coordinates, with the numbers the
  [Palworld wiki](https://palworld.wiki.gg/wiki/Maps) gives.
- While the server is off, its API is too: the widgets say that it doesn't answer.
- In **Admin → Automations**, Colony can announce something or save the world by itself.
- Kicking and banning people isn't offered.
