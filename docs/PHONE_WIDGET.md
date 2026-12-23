# Colony on your iPhone and in CarPlay

A small widget with three things: whether anything is wrong, what's next on your calendar, and
the drive. It runs in [Scriptable](https://scriptable.app), a free app that shows a script as a
widget. From iOS 26, [CarPlay can show small iPhone widgets](https://developer.apple.com/download/files/CarPlay-Developer-Guide.pdf),
also of apps without a CarPlay version.

> Not confirmed yet: that Scriptable's widget shows and refreshes in CarPlay. On the Home Screen
> it's an ordinary Scriptable widget.

## Set it up

Your phone has to reach Colony over **https**, also away from home
([REVERSE_PROXY.md](REVERSE_PROXY.md)).

1. In Colony, open **Admin → API** and make a key with only the **Phone widget** scope. It can
   read this summary and nothing else. The calendar shown is the one of the admin who makes it.
2. On the iPhone, open `https://<your-colony>/phone/colony-widget.js`, copy all of it, and paste
   it into a new script in Scriptable.
3. Run the script once. It asks for Colony's address and the key, and keeps them in the
   iPhone's keychain. Then choose **Preview**, or run it again, to see the widget.
4. Add a small Scriptable widget to the Home Screen, hold it, choose **Edit Widget** and pick the
   script.
5. For the car: **Settings → General → CarPlay → your car → Widgets → Add Widgets**.

## What it shows

- **Home**: the worst line of Needs attention, without the ones you hid there. A severe weather
  warning (not a watch) goes before everything else.
- **Next**: the next event or to-do with a time today; else what is on now, what is overdue, what
  has only a day, then tomorrow. Needs the module Calendar and reminders, 1.1.0 or newer.
- **Drive**: needs the module Commute. `+7` means seven minutes longer than usual.

A part whose module isn't installed is left out. iOS decides when a widget refreshes, so it can
be many minutes behind: the time of the last answer is at the bottom. When Colony can't be
reached, the widget says so rather than repeating an old "All good".

Your next calendar item is on the car's screen for everyone in the car.

## If it doesn't work

| It says                    | What to do                                                                |
| -------------------------- | ------------------------------------------------------------------------- |
| Open Scriptable to connect | Run the script inside Scriptable and enter the address and key.           |
| Key not accepted           | The key was revoked or expired, or lacks the scope. Make a new one.       |
| Update Colony first        | This Colony is older than the widget.                                     |
| Can't reach Colony         | No connection, or something answers before Colony, such as a sign-in page |

With Cloudflare Access in front of Colony, the script can't sign in there: add a bypass for the
path `/api/v1/glance`. Colony still asks for the key.

## For other tools

`GET /api/v1/glance` with a key of the scope `glance` or `read`:

```json
{
  "at": "2026-12-23T22:00:00.000Z",
  "home": {
    "state": "critical",
    "title": "nas-01 is offline",
    "detail": null,
    "problems": 2,
    "unchecked": []
  },
  "next": {
    "kind": "event",
    "title": "Dentist",
    "day": "2026-12-23",
    "start": "2026-12-23T23:00:00.000Z",
    "when": "today"
  },
  "drive": { "to": "Home", "minutes": 31, "usualMinutes": 24, "at": "2026-12-23T21:58:00.000Z" }
}
```

`state` is `ok`, `warning`, `critical` or `unknown`; `when` is `now`, `today`, `tomorrow` or
`overdue`. `next` and `drive` can be null.
