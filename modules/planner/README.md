# Calendar and reminders

Your calendar, to-dos and quick notes, with reminders that reach your phone. Everything is
**private to you** unless you tick **Share** on an item; then everyone who signs in to this
Colony sees it, and can tick off a shared to-do.

- **Calendar page**: month, week and agenda, with your to-dos and notes next to it.
- **Widgets**: Agenda, Month, To-dos and Quick notes. On a board they show the things of whoever
  is looking; without signing in they show nothing.

## Adding things in plain words

The quick-add box shows what it understood while you type:

| You type                                       | You get                              |
| ---------------------------------------------- | ------------------------------------ |
| `call the dentist tomorrow at 3pm`             | A to-do with a reminder at 3:00 PM   |
| `remind me in 20 minutes to check the oven`    | A reminder in 20 minutes             |
| `water the plants every 3 days`                | A to-do that comes back              |
| `pay rent on the 1st of every month`           | The same, monthly                    |
| `note: the filter is 20x25x1`                  | A note                               |

## Reminders

A reminder goes to the notification channels that belong to you (Teams, Slack, ntfy and the
others Colony has), and shows in Colony with **Done** and **Later**. An admin sets channels up
under **Admin → Notifications** and picks whose they are. Things with a day but no time remind
you at 9:00; change that in the calendar's settings.

Reminders that came due while Colony was off go out when it starts again.

## Google Calendar

Colony connects to Google directly and makes a calendar called **Colony** in your account. What
you add here with a day goes there, and what you add, move or delete in that calendar comes
back. Your main calendar and others are shown, but Colony only has permission to read them.
Notes and to-dos without a day stay in Colony.

Google wants every Colony to have an app of its own. It's free and done once by an admin, in
**Calendar → Settings**, where these steps are with the address to copy:

1. In Google Cloud, make a project and turn on the **Google Calendar API**.
2. In **Google Auth Platform**, name the app, choose **External** and enter your email address.
3. Under **Audience**, press **Publish app**. In testing, Google ends every sign-in after seven
   days. Google doesn't have to verify an app that only you and a few others use.
4. Under **Clients**, create a **Web application** with the redirect URI the page shows.
5. Paste the **Client ID** and **Client secret** in Colony.

Then everyone presses **Connect Google Calendar** for their own account. Google warns that it
hasn't verified the app: it's your own, so choose **Advanced** and continue.

If you open Colony without `https://`, Google can't return to it: you end up on a page that
doesn't load, and paste its address in Colony.

## Adding from elsewhere

Anything that can send a web request can add a to-do or reminder, with an API key of yours that
has the **actions** scope (Settings → API keys):

```
curl -X POST https://colony.example.com/api/v1/actions/planner.add/run \
  -H "Authorization: Bearer <your key>" -H "Content-Type: application/json" \
  -d '{"params": {"text": "take out the trash every Tuesday at 7pm"}}'
```

## Good to know

- Colony checks Google every minute. When something changed on both sides, the later change
  wins.
- A to-do is an event in Google Calendar, with a ✓ in front once it's done.
- "Remind me that morning" can't be passed on to Google's own reminders; Colony sends it.
