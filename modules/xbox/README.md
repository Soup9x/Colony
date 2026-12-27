# Xbox

Which of your Xbox friends are online, and what they are playing. Colony only reads; it changes
nothing on Xbox and can't send messages or invites.

## Widget

- **Xbox friends**: a card per game that friends are playing right now, with who plays it, what they
  do in it and on which device. Below it, friends who are online but not playing, and who was online
  in the last day. Your favorites come first.

## Setting it up

Microsoft wants everyone who connects something to Xbox to register it as an app of their own.
That's free. In Colony, open **Admin → Xbox account**; the page has these steps:

1. Open [App registrations](https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade)
   at Microsoft Entra and choose **New registration**. A personal account needs a directory first:
   create one under **Manage tenants**, or register the app with a work account.
2. Any name will do. Under supported account types, choose **Personal Microsoft accounts only**.
   Leave the redirect URI empty.
3. In the app, open **Authentication**, turn on **Allow public client flows** and save.
4. Paste the app's **Application (client) ID** in Colony and choose **Get a code**. Open the address it
   shows on any device, enter the code, and sign in with the account you play with. There is no
   client secret.

The account must belong to an adult: Xbox refuses child accounts.

## Good to know

- Friends who appear offline on Xbox are offline here too.
- On a public board, visitors see your friends' gamertags and pictures. Turn off **Show who it is** in
  the widget to show only the games. Real names are never shown.
- Friends are read once a minute, only while a board shows them. Once a day Colony renews the
  sign-in, which would otherwise end after 90 days without use.
- With the **Playtime** module installed, Colony also reads your own hours per game, every 15
  minutes. PC games from other stores that Windows saw running are left out.
- Colony keeps the sign-in encrypted and talks to Microsoft and Xbox directly, with no service in
  between. To take it back, choose **Disconnect** and remove the app from your Microsoft account.
- Xbox doesn't document these services for apps like this one. The module uses them the way Home
  Assistant's Xbox integration does; if Microsoft changes them, the widget says what went wrong.
- Game art and pictures load in your browser straight from Xbox's image servers.

This module isn't made or endorsed by Microsoft. Xbox is a trademark of Microsoft.
