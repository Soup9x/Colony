# Claude Code

What your Claude Code agents are doing, on the Colony dashboard: who is working, who needs you, how
many tokens it takes, and how much of your plan is left. Colony only watches. It can't answer an
agent or give it orders.

## Widgets

- **Claude agents**: a card per session. Those that need your permission or an answer come first.
  A cloud session opens on claude.ai when you click it.
- **Claude usage**: tokens or estimated cost per day, by project and by model.
- **Claude plan limits**: how much of the 5-hour and weekly limits is used, and when they reset.

When an agent has waited for two minutes, or stopped on an error, Colony sends a notification to
your channels. It is also listed in **Needs attention**. The minutes are in the module's settings.

## Connecting a computer

1. In Colony, open **Admin → Claude Code** and choose **Connect a computer**.
2. Copy the message it shows and send it to Claude Code on that computer. It adds the settings to
   your `~/.claude/settings.json`. You can also add them yourself.
3. Restart Claude Code.

The plan's limits come through Claude Code's status line, the line below the prompt. Colony answers
with the model, the context and the limits to show there. If you have a status line of your own,
keep it: only the limits widget stays empty then.

## Connecting a cloud environment

Sessions on claude.ai/code need two things in their environment's settings: Colony's domain among
the allowed domains, and the variables that the setup page shows. Sessions started after that
report. Anyone who can edit the environment can read the variables; the key in them can only report
to this module.

|                               | Computer | Cloud                                     |
| ----------------------------- | -------- | ----------------------------------------- |
| Working, and on what          | Yes      | Yes                                       |
| Needs you, finished or failed | Yes      | Only "Done or waiting for you"            |
| Tokens and estimated cost     | Yes      | Yes                                       |
| Plan limits                   | Yes      | No, but a computer's cover the whole plan |

Colony's address has to be reachable from there. When Colony is behind Cloudflare Access or another
sign-in of its own, let `/api/v1/inbox/*` through; Colony checks the key itself.

## What is kept

Colony keeps the session's name, the project's name, the model, what kind of tool is running, times and
token counts. Sessions stay for 7 days, token counts for 90.

Claude Code's hooks also carry your prompt, Claude's last answer and folder paths, and its events
your email address. They reach Colony but are neither stored nor logged.

Session and project names can say a lot. Turn them off per widget when others see the board.

## Good to know

- **Cost** is Claude Code's own estimate at API prices. A Pro or Max plan isn't charged that, and
  Anthropic has no way for Colony to read the plan's bill.
- **Tokens** counts what Claude reads for the first time or writes. Text it reads again from its cache
  is many times more, but counts for far less, so it is shown apart.
- A computer that is switched off in the middle of a task shows as finished after a while.
- Usage from claude.ai chats isn't included, but it does count toward the plan's limits.
