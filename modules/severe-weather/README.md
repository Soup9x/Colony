# Severe weather

Official warnings for your area, from the US National Weather Service. Free, no account, United
States and its territories only.

- **Widget**: the warnings, watches and advisories in force, worst first, with how long each lasts.
  When there are none, it says so.
- **Needs attention**: lists warnings and watches. Warnings the Weather Service calls severe or
  extreme are red, the rest is yellow.
- **Notifications**: one for each new warning, and another only when it gets worse (say, a
  thunderstorm warning raised to "destructive").
- **Page**: a click on a warning opens its full text, with what to do.

## Setting it up

1. Install it under **Admin → Modules** and open its page.
2. Under _Settings_, search for your city or ZIP code, pick it and save. Storm warnings are drawn
   as shapes that can cover part of a county, so for the best match replace the coordinates with
   those of your home.
3. Choose what goes to Needs attention (at first: warnings and watches) and what is sent as a
   notification (at first: warnings). Notifications need a channel under **Admin →
   Notifications**.

A **warning** means it's happening or about to. A **watch** means it may happen. An **advisory** is
for weather that is a nuisance more than a danger; statements are treated the same.

Colony asks once a minute. If it can't for ten minutes, the widget and Needs attention say so
instead of "No warnings". Don't rely on Colony alone in an emergency: it needs your power, your
internet and the Weather Service's website to work.

## Permissions

- Connect to `api.weather.gov`: the warnings. The Weather Service sees your server's address and
  the coordinates you set.
- Connect to `geocoding-api.open-meteo.com`: finds the place you type.

```sh
pnpm test         # unit tests against the fake core
pnpm run pack     # severe-weather-1.0.0.zip
```
