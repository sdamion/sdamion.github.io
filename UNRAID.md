# Unraid Website Deployment

This image runs the website and its same-origin API proxy. It uses the existing
backend at https://koios.seedorf.it; it does not deploy or update koios-proxy.
No website data volume or credentials are required.

## Deploy The Supplied Image

Transfer `tdsp-website-unraid.tar.gz` and `compose.unraid.yml` to the same folder
on Unraid, for example `/mnt/user/appdata/tdsp-website`, then run there:

```sh
docker load -i tdsp-website-unraid.tar.gz
docker compose -f compose.unraid.yml up -d
docker compose -f compose.unraid.yml ps
```

The image is `tdsp-website:local`, built for `linux/amd64` (Intel/AMD Unraid).
The Compose file can also be imported into an installed Compose manager after
loading the image. No registry login is needed.

## Hostname And HTTPS

Point local DNS for `info.seedorf.it` to your reverse proxy's LAN IP.
Configure the reverse proxy for `info.seedorf.it` to forward HTTP to your
container at `192.168.1.192` on port `8080`. Preserve the original Host header.
Terminate HTTPS at the reverse proxy using a certificate trusted by your browser.
Open https://info.seedorf.it.

The Compose file attaches to Unraid's existing external `br0` network with the
dedicated address `192.168.1.192`. Ensure this address is unused and outside the
DHCP allocation pool. No host port mapping is needed. Direct LAN access is at
http://192.168.1.192:8080. Docker/Unraid network settings must permit the reverse
proxy to reach the container; host-to-macvlan isolation can otherwise block it.
Use HTTPS on the named site for wallet/passkey features; non-localhost HTTP is
not a secure browser context. Add `https://info.seedorf.it` to the backend's
permitted website and wallet-auth origins using its existing configuration.
Passkey RP/origin settings must also match; existing passkeys for a different
domain are not automatically transferable. Do not disable origin verification.

Keep the website port on your LAN; do not port-forward it from the internet.
The container healthcheck tests the website itself. Test backend reachability at
https://info.seedorf.it/__health_proxy__.

## Build Or Update From Source

With a current checkout containing these deployment files and the tracked
Portfolio bundle, build on Unraid:

```sh
docker build --pull --platform linux/amd64 -t tdsp-website:local .
docker compose -f compose.unraid.yml up -d --force-recreate
```

On another Docker machine, export the built image for Unraid:

```sh
docker save tdsp-website:local | gzip > tdsp-website-unraid.tar.gz
```

Review changes before updating. This image uses the official Node.js 24 Alpine
base; rebuild with `--pull` to incorporate base-image security updates.
