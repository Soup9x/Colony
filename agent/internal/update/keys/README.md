# Agent update signing keys (public)

Every `*.pem` file here is an Ed25519 **public** key in PKIX PEM form. It is compiled into the
agent, which accepts a self-update only if it carries a valid signature from one of these keys
(see `../signature.go` and docs/AGENT.md#updates). The matching private key exists only as
the `COLONY_AGENT_SIGNING_KEY` secret of the release workflow (and in your offline backup):
never on a Colony server, never in this repository.

Create a key pair with `deploy/agent-signing-key.sh`. To rotate, add the new public key here,
release, and remove the old one a release later, once agents have updated to a build that
knows both.

A build from a clone (`install.sh --build`, "Update now") adds one more at build time,
`local-install.pem`: the public half of that install's own key (`agent-signing.key` in its
install folder). It is never committed (`.gitignore`), and release builds refuse it.

With no key at all (forks, a plain `docker build`), agents refuse every self-update; update
them by running a new install command instead.
