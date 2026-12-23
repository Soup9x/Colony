# Cloudflare

Your Cloudflare account on the Colony dashboard: whether your tunnels are up, and when
certificates and domains expire. Colony only reads; it changes nothing at Cloudflare.

## Widgets

- **Cloudflare**: whether the tunnels are up, the first certificate and domain to expire, and
  what needs a look.
- **Cloudflare tunnels**: every tunnel with its connections, data centers, cloudflared version
  and the public names behind it.
- **Certificates and domains**: everything with an end date, soonest first.

The **Needs attention** widget lists tunnels that are down or lost connections, and the
certificates and domains below.

## Setting it up

1. Sign in at [dash.cloudflare.com](https://dash.cloudflare.com/profile/api-tokens) and open
   **My Profile → API Tokens → Create Token → Create Custom Token**.
2. Add these permissions, all **Read**:

   | Permission                      | For                                 |
   | ------------------------------- | ----------------------------------- |
   | Account · **Cloudflare Tunnel** | Tunnels and their public names      |
   | Account · **Registrar Domains** | When domains expire                 |
   | Zone · **Zone**                 | Which domains and account there are |
   | Zone · **SSL and Certificates** | When certificates expire            |

   Under **Zone Resources**, choose **All zones**.

3. In Colony, open **Admin → Integrations**, add **Cloudflare** and paste the token.

If you leave a permission out, Colony leaves that part out and says so. Fill in the **Account ID**
only when the token can read several accounts and you want one.

## When it warns

| What                               | Warns                                                    |
| ---------------------------------- | -------------------------------------------------------- |
| Tunnel                             | It's down, or lost some of its connections               |
| Certificate that Cloudflare renews | 15 days before the end (Cloudflare renews 30 days ahead) |
| Certificate you uploaded           | 30 days before the end                                   |
| Domain that renews automatically   | 14 days before the end (Cloudflare renews 30 days ahead) |
| Domain that doesn't                | 30 days before the end                                   |

Certificates with a shorter life have a later warning. The spare certificates that Cloudflare
keeps aren't shown, so an old one of those never counts.

To get a message as well, add a rule under **Admin → Alerts** on the status of this module.
Colony checks every five minutes, also when no board is open.

## Good to know

- "Up" means that the tunnel is connected to Cloudflare. It doesn't say that the service behind
  it works: use Pulse or an Apps tile for that.
- On a public board, visitors see the public names of your tunnels. Turn off **Show public names**
  in the tunnels widget to leave them out.
- Cloudflare only knows the end date of domains registered with Cloudflare. Others say
  "registered elsewhere".
- The public names of a tunnel set up with a file next to cloudflared aren't known to Cloudflare.
- Certificates and domains are read once an hour, and every ten minutes when one ends within 30
  days. Limits: 50 domains for certificates, 200 tunnels per account.
