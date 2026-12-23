# Needs attention

One widget for the top of your start page: does anything need you right now? When nothing does,
it says **All good**.

## What it lists

- **Colony itself:** agents that are offline, integrations that can't be reached, modules that
  crashed, a backup that failed or is overdue, and alert rules that are firing (not those with
  severity _info_).
- **Modules,** when they are installed:
  - _Docker:_ containers that keep restarting, are unhealthy, stopped with an error, or are
    stopped although their restart policy is `always` or `unless-stopped`.
  - _Host stats:_ disks from 85% full, in red from 95%.
  - _Pulse:_ monitors that are down.
  - _Apps:_ tiles whose app doesn't answer, if the tile was on a board someone looked at in the
    last day and shows its status dot.
  - _Stratum_ and _UniFi:_ network devices that are down or have a problem.
  - _Disks_ and _UPS:_ failing drives, degraded pools, running on battery.
  - _Spotify:_ when it wants you to sign in again.

Red means it doesn't work, amber that it soon won't or works only partly. A line opens the place
where you look into it. Devices in a maintenance window are left out.

If a module doesn't answer in time the widget says which one, instead of "All good".

## Hiding a line

Admins can hide a line with the eye button: for a day, until it's fixed (it comes back when the
problem does), or always, for a PC that is off at night, say. Hidden lines are counted at the
bottom, where you can show them again. Hiding is for everyone and on every board. It doesn't
change notifications.

"Fixed" means that the problem was gone for 10 minutes.

## Who sees it

Everyone who sees the board, visitors of a public one included. The list names devices and
services, so think twice before putting it on a public board.

## For module authors

A module adds lines of its own with the `attention` hook: see `docs/MODULES.md`.
