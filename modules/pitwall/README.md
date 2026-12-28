# Pitwall

Formula 1 from your own [Pitwall](https://github.com/Soup9x/Pitwall) server: the next race weekend
and the championship. Colony only reads; it changes nothing in Pitwall.

## Widgets

- **Race weekend**: a countdown to the next session, every session of the weekend with its weather,
  the tires and the grid penalties. While a session is on, it says so.
- **F1 standings**: the top 10 drivers and top 5 teams in team colors, with their points, the gap to
  the leader and the places won or lost. A star marks the drivers you follow in Pitwall, and their
  teams. Choose drivers, teams or both in the widget's settings.

## Setting it up

1. In Pitwall, open **Account → Kiosk display** and choose **Create a kiosk link**. If you already
   have one for a wall screen, use that: a new link turns the old one off.
2. Copy the link under **Show my kiosk link**.
3. In Colony, open **Admin → Integrations** and add **Pitwall**. Enter the address where Colony
   reaches Pitwall, such as `http://192.168.1.20:8080`, and paste the link.

If Pitwall is behind a sign-in page such as Cloudflare Access, use its address on your network.

## Good to know

- For Admin → Automations there are two events: a session starts, and a session starts in 15 minutes.
  They go by the schedule, so a delayed start isn't noticed.
- **Spoilers:** the widgets follow the spoiler mode of the Pitwall account that made the link. While
  Pitwall holds a result back, the standings stay hidden until that account marks the event as
  watched. That goes for everyone who sees the board.
- Session times follow Colony's time zone and clock. Temperatures come as Pitwall words them, in the
  unit set there.
- The kiosk link contains a secret. Colony stores it encrypted and never sends it to a browser.
- Pitwall is asked at most every 15 seconds, and only while a board shows a widget, apart from
  Colony's own check of the integration.
- Pitwall has no live timing, so there are no live positions here either.

This module isn't connected to Formula 1 or the FIA.
