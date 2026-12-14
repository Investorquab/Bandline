# Deploying Bandline

The service, user, folders and unit keep the internal name `tailfeed` from before the project was renamed Bandline.

Two parts: the programs go to Solana devnet once, and the server runs on an Ubuntu machine behind Caddy under systemd. The server keeps the feeds fresh, signs quotes, pays devnet fees for visitors' pulls and serves the page.

These scripts have been syntax-checked and the release build was tried on a clean archive. They have not yet been run end to end on a fresh server.

## What you need

- The Solana tools on the machine you deploy the programs from: Agave 4.5 for `solana`, plus Agave 3.1.8 for `cargo-build-sbf` if you build there. Devnet only deploys SBPF v3 programs, which `pnpm programs:build` makes. About 3 devnet SOL on the admin key.
- An Ubuntu server with Node 22, pnpm 10 (`corepack enable`), Caddy, and a domain pointing at it.
- A CoinGecko API key.
- Three keypair files, made with `solana-keygen new`: admin (deploys and sets up), publisher (signs quotes, holds no SOL), relayer (pays fees for visitors' pulls). Keep them out of the repository.

## Server layout

| Path                            | Owner and mode                 | What                           |
| ------------------------------- | ------------------------------ | ------------------------------ |
| `/opt/tailfeed/releases/<name>` | root, read-only to the service | one folder per release         |
| `/opt/tailfeed/current`         | root                           | link to the running release    |
| `/etc/tailfeed/tailfeed.env`    | root:tailfeed 640              | settings and the CoinGecko key |
| `/etc/tailfeed/keys/*.json`     | root:tailfeed 640              | publisher and relayer keypairs |
| `/var/lib/tailfeed`             | tailfeed 700                   | token list and post history    |
| `/var/backups/tailfeed`         | root 700                       | data backups, the last 10      |
| `/var/cache/tailfeed`           | tailfeed 700                   | pnpm store for release builds  |

The service runs as `tailfeed`, a system user with no shell, listens on 127.0.0.1:8787 only (set `PORT` in the env file and in the Caddy block if another service uses 8787), and can write only to `/var/lib/tailfeed`.

## 1. Programs on devnet

From the repository, with the admin key as the payer, so it becomes the programs' upgrade authority:

```bash
solana config set --url https://api.devnet.solana.com --keypair ~/.config/tailfeed/admin.json
```

```bash
pnpm install && pnpm programs:build
```

```bash
solana program deploy target/deploy/tailfeed.so --program-id <tailfeed program keypair>
```

```bash
solana program deploy target/deploy/tailvault.so --program-id <tailvault program keypair>
```

Then set up Bandline once, with the same admin key. Setup only accepts the program's upgrade authority.

```bash
RPC_URL=https://api.devnet.solana.com ADMIN_KEYPAIR=~/.config/tailfeed/admin.json PUBLISHER_KEYPAIR=~/.config/tailfeed/publisher.json pnpm --filter @tailfeed/server init-config
```

Fund the relayer with a little devnet SOL:

```bash
solana transfer --allow-unfunded-recipient "$(solana-keygen pubkey ~/.config/tailfeed/relayer.json)" 0.5
```

## 2. First server deploy

On the server, as root, from a copy of this folder:

```bash
./setup.sh
```

Copy the publisher and relayer keypairs to `/etc/tailfeed/keys/`, then:

```bash
chown root:tailfeed /etc/tailfeed/keys/*.json && chmod 640 /etc/tailfeed/keys/*.json
```

Create `/etc/tailfeed/tailfeed.env` from `apps/server/.env.example` with your editor, and set at least `COINGECKO_API_KEY`, `RPC_URL`, `PUBLISHER_KEYPAIR=/etc/tailfeed/keys/publisher.json`, `RELAYER_KEYPAIR=/etc/tailfeed/keys/relayer.json`, `DATA_DIR=/var/lib/tailfeed`, `TRUST_PROXY=1` and `WEB_DIST=/opt/tailfeed/current/apps/web/dist`. Then:

```bash
chown root:tailfeed /etc/tailfeed/tailfeed.env && chmod 640 /etc/tailfeed/tailfeed.env
```

On your own machine, make a release archive from a commit. Only committed files go in, so nothing private travels:

```bash
git -c core.autocrlf=false archive --format=tar.gz -o "tailfeed-$(git rev-parse --short HEAD).tar.gz" HEAD
```

Copy it to the server and install it there:

```bash
./release.sh /tmp/tailfeed-<commit>.tar.gz
```

Add the site block from `Caddyfile.example` to `/etc/caddy/Caddyfile` with your domain, then:

```bash
systemctl reload caddy
```

Check everything:

```bash
./verify.sh <your domain>
```

## Updates

Make a new archive from the new commit and run `release.sh` with it. It backs up the data folder, builds the release as the service user, switches `current`, restarts the service and waits for `/api/health`. If the new release doesn't answer within a minute, it switches back to the previous one and restarts that. It keeps the last three releases.

## Day to day

```bash
systemctl status tailfeed
```

```bash
journalctl -u tailfeed -n 100 --no-pager
```

The relayer's balance falls with each visitor's pull. Check it now and then with `solana balance <relayer address> --url devnet`.

## Restore

Stop the service, unpack a backup over the data folder and start again:

```bash
systemctl stop tailfeed && tar -xzf /var/backups/tailfeed/data-<time>.tar.gz -C /var/lib && systemctl start tailfeed
```

## If a secret leaks

- CoinGecko key: revoke it in the CoinGecko dashboard, put the new one in the env file, `systemctl restart tailfeed`.
- Publisher key: make a new one and make it the publisher, with the admin key (the admin and the guards stay as they are). Then point `PUBLISHER_KEYPAIR` at the new file and restart. Until then, feeds can carry prices signed with the old key.

```bash
RPC_URL=https://api.devnet.solana.com ADMIN_KEYPAIR=~/.config/tailfeed/admin.json PUBLISHER_KEYPAIR=<new publisher keypair> pnpm --filter @tailfeed/server set-publisher
```

- Relayer key: make a new one, fund it, update the env file, restart. Move any SOL left on the old one.
- Admin key: it can change the publisher and the guards, and upgrade the programs. Move upgrade authority and admin to a new key as soon as possible.

## Firewall

Only 22, 80 and 443 need to be open:

```bash
ufw allow OpenSSH && ufw allow 80,443/tcp && ufw enable
```
