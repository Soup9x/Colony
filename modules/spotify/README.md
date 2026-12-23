# Player for Spotify

What your Spotify account is playing, live on a board: the cover, the progress, and buttons to
play, pause and skip. The background takes on a color of the cover.

A small menu shows what's **up next**, **recent** tracks, your **playlists** and your
**devices**, with the volume. In a widget four rows tall it sits under the player; in a smaller
one it opens with the button at the right. Click a track or playlist to play it, or a device to
move the music there.

## Setting it up

Spotify wants everyone who connects something to their account to register it as an app of their
own. That's free, but **needs Spotify Premium**. In Colony, open **Admin → Spotify account**;
the page has these steps with the address to copy:

1. In [Spotify's developer dashboard](https://developer.spotify.com/dashboard), create an app
   (any name), tick **Web API**, and enter the **Redirect URI** the page shows.
2. Paste the app's **Client ID** in Colony and sign in. The client secret isn't needed.
3. If you opened Colony with `http://`, your browser then shows a page that can't be reached,
   because Spotify only returns to `https://` addresses. Copy that page's whole address and
   paste it in Colony. With `https://` this step isn't there.

Then add **Now playing on Spotify** to a board.

Spotify ends every sign-in after six months. Colony sends a notification a week before; doing
step 2 again renews it.

## Good to know

- **How live it is:** Colony asks Spotify every 10 seconds while something plays and every 30
  while nothing does, and only while a board with the widget is open. Spotify limits how much
  an app may ask without saying where the limit is. If it's reached, the widget says until when
  Spotify wants Colony to wait.
- **Who sees what:** everyone who can see the board sees what's playing and on which device,
  visitors of a public board included. Signed-in viewers also see up next and recent tracks.
  Only admins get the playback buttons, and the playlist and device tabs. (The tabs are left out
  for viewers, but Colony would answer a viewer who asked its API for those lists.)
- Your browser loads the covers from Spotify's image servers. The sign-in is stored encrypted,
  and Colony keeps no listening history.
- One account. Tracks from **Up next** and **Recent** play with the ones listed after them.
- To take Colony's access away at Spotify too, remove the app at
  [spotify.com/account/apps](https://www.spotify.com/account/apps/).

Not made or endorsed by Spotify.
