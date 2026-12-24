# Other ways to sign in

Besides its own passwords (with 2FA and passkeys), Colony can sign people in through
**Cloudflare Access**, **LDAP / Active Directory** and **RADIUS**. All are off until an admin
sets them up under **Settings → Sign-in methods**. Each form has a **Test** button that tries the
settings before they're saved.

How they work together:

- **Colony passwords always keep working.** A server that is down or a wrong setting can't lock
  you out. If you lose the password too, use `docker exec colony colony reset-admin`.
- **People are linked to accounts by an admin**, under "Linked people" on the same page. An
  account that happens to have the same name is never used by itself: whoever controls names in
  the directory could otherwise become your admin.
- **Create a viewer account for new people** (off by default) gives everyone the method lets in a
  view-only account. Outside sign-ins never make an admin or change a role. Such an account has no
  Colony password until an admin resets it under Admin → Users. Deleting the account isn't
  enough to keep the person out while this is on: block them at the outside service.
- **Two-factor**: Colony still asks for its own code when the account has 2FA. For Cloudflare
  Access and RADIUS you can say that they already check a second factor; then it doesn't.
- Turning a method off, or unlinking a person, ends the sessions that came in that way.
- Every try is in the sign-in log with its method and address.

## Cloudflare Access

For a Colony behind a Cloudflare tunnel ([REVERSE_PROXY.md](REVERSE_PROXY.md)). Access asks people
to sign in at Cloudflare (with Google, Entra ID, Authentik, a one-time code, …) before they reach
Colony. The sign-in page then shows **Continue as you@example.com**.

1. In the [Cloudflare dashboard](https://dash.cloudflare.com), open **Zero Trust → Access controls
   → Applications** and add a self-hosted application for Colony's public hostname, with a policy
   that allows your e-mail address.
2. If agents connect through that hostname, edit the application, and under **Destinations →
   Manage public paths** add `/agent/*`, then **Apply** and **Save**. Otherwise they are cut off:
   they can't sign in to Access, and authenticate with their own credential. The same goes for
   scripts and webhooks that call Colony from outside, and for Claude Code (`/api/v1/inbox/*`).
3. Public kiosk boards need a login at Cloudflare too, unless you open them on the LAN address.
4. Copy the **Application Audience (AUD) tag** from the application's **Additional settings**, and
   your **team domain** (`yourteam.cloudflareaccess.com`) from the Zero Trust settings.
5. Open Colony **at its Cloudflare address**, enter both under Settings → Sign-in methods, press
   **Test**, and save. Colony then offers to link your e-mail address to your account.

Colony checks the signed token Cloudflare adds to each request: signed by your team's keys, for
this application, not expired. The e-mail header next to it is ignored, since anyone who can reach
Colony's port directly could send one. Colony needs outgoing HTTPS to your team domain.

## LDAP / Active Directory

| Field              | Active Directory for `example.lan`                                                        |
| ------------------ | ----------------------------------------------------------------------------------------- |
| Server             | `ldaps://dc1.example.lan`                                                                 |
| Search under       | `DC=example,DC=lan`                                                                       |
| Service account    | `colony@example.lan`: an ordinary domain user, no admin rights                            |
| Username attribute | `sAMAccountName` (elsewhere usually `uid`)                                                |
| Only this group    | optional, the full DN: `CN=Colony users,OU=Groups,DC=example,DC=lan`; nested groups count |
| CA certificate     | the certificate of the CA that issued the domain controller's certificate                 |

People sign in with their short user name (`nolan`, not `EXAMPLE\nolan`).

**The connection is always encrypted and the certificate always checked**; there is no switch to
turn that off. `ldap://` is upgraded with STARTTLS before any password is sent. So the domain
controller needs a certificate, which it has when Active Directory Certificate Services runs in
the domain. Without that, LDAPS doesn't answer and the test says so. In PowerShell on the domain
controller:

```powershell
# Does the domain controller have a certificate for LDAPS? Look at Subject/DnsNameList and Issuer.
Get-ChildItem Cert:\LocalMachine\My | Format-List Subject, DnsNameList, Issuer, NotAfter
# The base DN, and a group's DN
(Get-ADDomain).DistinguishedName
(Get-ADGroup "Colony users").DistinguishedName
# The CA certificate as text, ready to paste into Colony (use your CA's name)
$ca = Get-ChildItem Cert:\LocalMachine\Root | Where-Object Subject -like "*YourCAName*" | Select-Object -First 1
"-----BEGIN CERTIFICATE-----`n" + [Convert]::ToBase64String($ca.RawData, "InsertLineBreaks") + "`n-----END CERTIFICATE-----"
```

Colony's container must be able to resolve the server's name: check that the Docker host uses
your domain's DNS server.

Links go by user name. If you give a former user's name to someone else, unlink it first.

## RADIUS

For Windows NPS, FreeRADIUS and services with a RADIUS front, such as Duo or Authentik.

1. On the RADIUS server, add the Docker host's address as a **client** with a long random shared
   secret, and allow **PAP** for it. In NPS, also turn on "Access-Request messages must contain
   the Message-Authenticator attribute".
2. In Colony, enter the server, port (usually 1812) and secret, and test with a user name and
   password.
3. If people confirm the sign-in on their phone, raise "Seconds to wait".

RADIUS protects the password with little more than the shared secret, so keep it on a network you
trust, and prefer LDAP when you have the choice. Colony signs its requests and **refuses answers
without a Message-Authenticator**, because they can be forged
([CVE-2024-3596](https://www.blastradius.fail/)). If the test says so, update the server. Prompts
for a second code (Access-Challenge) aren't supported; put the code at the end of the password if
your server takes that, or use one that asks on the phone. User names count as the same whatever
their upper and lower case.
