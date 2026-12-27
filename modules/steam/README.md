# Steam

What your Steam friends are playing, and which games on your wishlist are on sale. Colony only
reads; it changes nothing on Steam.

## Widgets

- **Steam friends**: a card per game that friends are playing right now, with who plays it. Below
  it, the friends who are online but not playing. A game opens its store page, a friend their
  profile.
- **Steam wishlist sales**: the games on your wishlist that are on sale, with the old and new price
  and when the sale ends. Choose the smallest discount and the order in the widget's settings.

## Setting it up

1. Sign in at [steamcommunity.com/dev/apikey](https://steamcommunity.com/dev/apikey) and register a
   key. Steam asks for a domain name; any will do. Steam only gives keys to accounts that have
   spent some money there.
2. Copy the address of your profile page. In Steam: your name at the top, **View my profile**, then
   right-click the page and choose **Copy page URL**.
3. In Colony, open **Admin → Integrations**, add **Steam**, paste both and set your country.
4. Steam only hands out what is public. If Colony says it can't see your friends or your wishlist,
   open **Edit Profile → Privacy Settings** on your profile and set _My profile_, _Game details_
   and _Friends List_ to **Public**.

Keep the key to yourself. It can be revoked on the page where you made it.

## Good to know

- A friend whose profile or game details are private shows as offline, or as online without a game.
- On a public board, visitors see your friends' names and pictures. Turn off **Show who it is** in
  the widget to show only the games.
- With the **Playtime** module installed, Colony also reads your own hours per game, every 15
  minutes. It needs _Game details_ to be public, with "Always keep my total playtime private" off.
- Friends are read once a minute and prices every half hour, only while a board shows them.
  Steam allows 100,000 requests a day; this uses a few thousand at most.
- Game art and profile pictures load in your browser straight from Steam's image servers.
- Limits: the first 1,000 games of a wishlist, and 2,000 friends.

This module isn't made or endorsed by Valve. Steam is a trademark of Valve Corporation.
