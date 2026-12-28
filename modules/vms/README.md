# Virtual machines

Every virtual machine on your VMware ESXi hosts, and every virtual machine and container (LXC) on
your Proxmox VE servers: what is running, how busy it is, and what needs attention.

## Widgets

- **Virtual machines**: how many are running, a block for each one, the load of each server, and
  what is wrong.
- **Virtual machine cards**: a card for each one with its processor and memory use. It can show one
  server, only virtual machines or only containers, and leave out the stopped ones.
- **One virtual machine**: one of them, with its last hour.

Click one for its details: system, IP address, snapshots, whether it starts with its server, and
its processor and memory use over an hour, a day or a week (a standalone ESXi host keeps a day). Admins can start it, shut it down or
restart it there, after confirming. Shutting down asks the system inside to stop, like its power
button; the module can't pull the plug.

**Needs attention** lists servers that are offline, virtual machines that crashed or were halted by
a disk error or a question in ESXi, ones that are stopped although they are set to start with their server, and storage
for virtual machines that is 90% full.

## Setting up Proxmox

Colony needs an API token. In a shell on the Proxmox server (or **Shell** in its web interface),
as root:

```sh
pveum user add colony@pve
pveum acl modify / --users colony@pve --roles PVEAuditor
pveum user token add colony@pve colony --privsep 0
```

The last command shows the token's ID (`colony@pve!colony`) and its secret, once. This token can
only look. To start, shut down and restart from Colony too, also run:

```sh
pveum role add ColonyPower --privs VM.PowerMgmt
pveum acl modify /vms --users colony@pve --roles PVEAuditor,ColonyPower
```

Then, in Colony, open **Admin → Integrations**, add **Proxmox VE**, and fill in:

- **Address**: where you open Proxmox, such as `https://192.168.1.11:8006`. For a cluster, one of
  its servers is enough. Add an integration for each server that isn't in a cluster.
- **Token ID** and **Token secret**: from the command above.
- **Certificate to trust**: Proxmox signs its own certificates, and Colony always checks them.
  Paste what this shows:

  ```sh
  cat /etc/pve/pve-root-ca.pem
  ```

  Use the server's IP address or its name as Proxmox shows it: those are in its certificate. You
  don't need this when you gave Proxmox a certificate from a public authority.

## Setting up VMware ESXi

Turn on SSH for a moment (in ESXi: **Host → Actions → Services → Enable Secure Shell**), sign in
as root, and give Colony an account of its own that can only look:

```sh
esxcli system account add --id colony --password 'A-long-Passw0rd' --password-confirmation 'A-long-Passw0rd'
esxcli system permission set --id colony --role ReadOnly
```

ESXi makes its own certificate, and Colony always checks it, name included. So look which name it
is for:

```sh
openssl x509 -in /etc/vmware/ssl/rui.crt -noout -subject -ext subjectAltName
```

That name is the address to use, and Colony's server has to be able to find it: add it to your DNS
if it isn't there. An IP address only works when the certificate has it. When it says
`localhost.localdomain`, the host never got a name. Give it one, then make a new certificate and
restart ESXi's management (your virtual machines keep running, the web interface is away for a
minute):

```sh
esxcli system hostname set --fqdn=esxi1.home.lan
/sbin/generate-certificates
/etc/init.d/hostd restart
```

Then, in Colony, open **Admin → Integrations**, add **VMware ESXi**, and fill in:

- **Address**: `https://` and that name.
- **User name** and **Password**: of the account above.
- **Certificate to trust**: what `cat /etc/vmware/ssl/rui.crt` shows. After the certificate is
  renewed, paste the new one. This needs a Colony newer than 1.1.0; older ones refuse ESXi's own
  certificate.

Turn SSH off again when it works.

**To start, shut down and restart** from Colony too, make a role in ESXi under **Manage → Security
& users → Roles** with the rights **VirtualMachine → Interact → PowerOn, PowerOff and Reset**, and
give it to the account under **Host → Actions → Permissions** in place of Read-only. This needs a
paid license: with the free one, ESXi lets other programs look but not touch.

A **vCenter Server** works in the same way and shows all of its hosts; paste its root certificate.

## Good to know

- Starting, shutting down and restarting can also be steps in Admin → Automations.
- On a public board, visitors see the names and load of your virtual machines, but not the details.
- On ESXi, a virtual machine's IP address, shutting down and restarting need VMware Tools in it, and
  its memory use is what ESXi estimates to be in active use, which is less than what the system in it
  shows.
- ESXi locks an account after a few wrong passwords. Colony therefore tries a refused one again
  after an hour at the earliest; one you change in the integration is tried right away.
- On Proxmox, a virtual machine's IP address needs the QEMU guest agent in it. Before Proxmox 9 the token also
  needs the right `VM.Monitor` for that; without it the address is left out.
- With a Proxmox cluster, Colony asks the server you added about all of them. When that one is off, the
  widgets have nothing to show until it is back.
- On Proxmox, whether a stopped one is set to start with its server is looked up for five at a time and kept
  for ten minutes, so a new line in Needs attention can take a moment.
- Templates are left out.
- Hyper-V isn't supported yet.
