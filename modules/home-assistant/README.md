# Home Assistant

Your smart home on the Colony dashboard: the lights by room, the temperature everywhere, and what
is open, moving, leaking or running out of battery.

## Widgets

- **Lights**: every light by room, in the color and brightness it has now. Admins click one to
  switch it, drag its bar to dim it, or turn a whole room off. Viewers and visitors of a public
  board only look. Switches, such as a smart plug, appear only when you name them in the settings.
- **Room temperatures**: temperature, humidity and thermostat of every room, with a line for the
  last 24 hours.
- **Home sensors**: doors, windows and locks, motion, smoke and leaks, batteries, power, or air
  quality. What is open, on or low comes first.
- **One home sensor**: any single value in large, with a graph over 6 hours, a day or 3 days.

**Needs attention** lists smoke, gas and water alarms, and batteries that run low. Phones and
tablets are left out, as they run low every day.

In **Admin → Automations**, a rule can turn on one of Home Assistant's **scenes**, or turn a light
or switch on or off.

## Setting it up

1. In Home Assistant, sign in as an **administrator**, click your name at the bottom left, open
   **Security** and create a **long-lived access token**. Copy it: it is shown once.
2. In Colony, under **Admin → Integrations**, add **Home Assistant** with its address, such as
   `http://192.168.1.30:8123`, and the token.
3. Edit a board and add the widgets.

If `homeassistant.local` doesn't work as the address, use the IP address: names ending in `.local`
usually can't be looked up from inside a container.

Home Assistant tells which room something is in only to an administrator. With another account's
token everything works, but without rooms.

## Good to know

- The token can do anything in Home Assistant that its owner can. Colony keeps it encrypted, never
  sends it to the browser, and uses it only to read, to switch lights and switches, and to turn on
  the scenes an admin puts in an automation. A scene does whatever you gave it in Home Assistant,
  which can include locks and thermostats; otherwise Colony doesn't touch those.
- On an address with `http://` the token crosses your network unencrypted, as with Home Assistant's
  own apps. Use `https://` if others share the network.
- Everyone who can see a board sees what its widgets show, including whether a door is open. Think
  twice before putting **Home sensors** on a public board. Colony doesn't show where people are.
- Things you hide in Home Assistant are hidden here too. A light group is left out when its own
  lights are shown.
- A room shows one temperature. Fridges, water, chips and the like don't count. When Colony picks
  the wrong sensor, name the right ones in the widget's settings.
- A token that Home Assistant refuses is tried again only after ten minutes, because it counts each
  try as a failed sign-in and can block the address.
- Graphs need the history that Home Assistant keeps by itself (its recorder).
