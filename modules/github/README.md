# GitHub

Your GitHub projects on the Colony dashboard: open pull requests, failed checks and new releases.
Colony only reads; it changes nothing on GitHub.

## Widgets

- **GitHub**: whether the checks pass, how many pull requests are open, and the latest release.
- **Pull requests**: the open ones with the result of their checks, latest activity first.
- **Checks**: GitHub Actions on the main branch of each repository. Each bar is one run, and its
  height is how long it took.
- **New releases**: the latest release of your projects, and of others that you follow, such as the
  software you run at home.

The **Needs attention** widget lists checks that failed on a main branch.

## Setting it up

1. Sign in at github.com and open
   [**Settings → Developer settings → Personal access tokens → Fine-grained tokens**](https://github.com/settings/personal-access-tokens),
   then **Generate new token**.
2. Under **Repository access**, choose **All repositories**, or the ones you want.
3. Under **Permissions**, add these for repositories, all **Read-only**:

   | Permission        | For                   |
   | ----------------- | --------------------- |
   | **Actions**       | Whether checks passed |
   | **Contents**      | Releases              |
   | **Pull requests** | Open pull requests    |

   GitHub adds **Metadata** by itself.

4. In Colony, open **Admin → Integrations**, add **GitHub** and paste the token.

Public repositories can be read without these permissions; private ones can't. A token expires on
the date you chose there, and Colony then says that GitHub refused it.

A fine-grained token belongs to one owner. For the private repositories of an organization, make a
second token with that organization as its **Resource owner**, and a second integration.

## Which repositories

Without a list of your own, Colony shows the 20 repositories with the latest changes that you or
your organizations own, without forks and archived ones. Fill in **Only these repositories** to
choose them yourself (at most 25), and **Also show new releases of** for public projects of others
(at most 25).

## Messages

Add a rule under **Admin → Alerts**:

- on the **status** of this module, for checks that failed on a main branch (degraded);
- on the **event** `release.published`, for new releases. With `repository=home-assistant/core` as
  a filter it is only for that one.

Colony looks every five minutes, also when no board is open. A release can take half an hour to
show up.

## Good to know

- Everyone who can open a board sees what is on it. On a public board, turn off **Include private
  repositories** in the widget's settings.
- Checks are GitHub Actions. Results that other services report to GitHub aren't shown, because
  fine-grained tokens can't read those.
- The latest finished run of each workflow counts, among the last 30 runs. A cancelled or skipped
  run says nothing, so the one before it counts.
- Checks are read for the 25 pull requests with the latest activity. At most 50 pull requests a
  repository are shown.
- A repository without a push in the last day is asked about every ten minutes, others every minute.
