# Virtual machines

Every virtual machine and container (LXC) on your Proxmox VE servers: what is running, how busy
it is, and what needs attention.

## Widgets

- **Virtual machines**: how many are running, a block for each one, the load of each server, and
  what is wrong.
- **Virtual machine cards**: a card for each one with its processor and memory use. It can show one
  server, only virtual machines or only containers, and leave out the stopped ones.
- **One virtual machine**: one of them, with its last hour.

Click one for its details: system, IP address, snapshots, whether it starts with its server, and
its processor and memory use over an hour, a day or a week. Admins can start it, shut it down or
restart it there, after confirming. Shutting down asks the system inside to stop, like its power
button; the module can't pull the plug.

**Needs attention** lists servers that are offline, virtual machines that crashed or were halted by
a disk error, ones that are stopped although they are set to start with their server, and storage
for virtual machines that is 90% full.

## Setting it up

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

## Good to know

- On a public board, visitors see the names and load of your virtual machines, but not the details.
- A virtual machine's IP address needs the QEMU guest agent in it. Before Proxmox 9 the token also
  needs the right `VM.Monitor` for that; without it the address is left out.
- With a cluster, Colony asks the server you added about all of them. When that one is off, the
  widgets have nothing to show until it is back.
- Whether a stopped one is set to start with its server is looked up for five at a time and kept
  for ten minutes, so a new line in Needs attention can take a moment.
- Templates are left out.
- Hyper-V isn't supported yet.
