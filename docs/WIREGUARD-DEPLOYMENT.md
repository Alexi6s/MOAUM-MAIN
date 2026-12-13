# WireGuard commissioning template for MOAUM Site A ↔ Site B

The packaged default uses two loopback services on one host for local commissioning. A WireGuard tunnel between two processes on that same host does not create a separate failure domain and is not required for local HTTP loopback testing.

When Site B is moved to a different host, establish WireGuard before enabling the remote peer connection. Use unique key pairs generated on each endpoint. Never copy private keys into MOAUM, a browser form, source control or a ticket.

## Example addressing plan

- Site A VPN address: `10.77.0.1/32`
- Site B VPN address: `10.77.0.2/32`
- UDP tunnel port: `51820` (adjust to the network policy)
- Site B application: TCP `3100` behind HTTPS reverse proxy; allow only the VPN source address to reach the proxy/application.

## Site A peer template

```ini
[Interface]
Address = 10.77.0.1/32
PrivateKey = <GENERATE-LOCALLY-ON-SITE-A>
ListenPort = 51820

[Peer]
PublicKey = <SITE-B-PUBLIC-KEY>
Endpoint = <SITE-B-PUBLIC-IP-OR-DNS>:51820
AllowedIPs = 10.77.0.2/32
PersistentKeepalive = 25
```

## Site B peer template

```ini
[Interface]
Address = 10.77.0.2/32
PrivateKey = <GENERATE-LOCALLY-ON-SITE-B>
ListenPort = 51820

[Peer]
PublicKey = <SITE-A-PUBLIC-KEY>
AllowedIPs = 10.77.0.1/32
PersistentKeepalive = 25
```

## Required firewall policy

- Permit UDP `51820` only as required to establish the WireGuard tunnel.
- Permit the Site A VPN address `10.77.0.1` to reach the Site B HTTPS peer API.
- Deny public access to the Site B application port.
- Do not expose the Site B admin UI publicly; route it through an authenticated management VPN or trusted access proxy.
- Restrict Site B outbound access to the minimum required for OS updates, time synchronization and monitoring.

## TLS and application configuration

Terminate TLS at a maintained reverse proxy on Site B. The peer URL entered in Site A must be `https://<site-b-vpn-dns-or-address>`. Configure the reverse proxy to pass `X-Forwarded-Proto: https`, set `OFFSITE_HTTPS_TERMINATED=true` only after validating the proxy, and ensure the Site B process is not directly reachable from the public interface. The Site A peer client rejects non-loopback HTTP URLs.

WireGuard authenticates the network peer. The Site B bearer token separately authenticates the MOAUM replication client. Keep both controls enabled; one does not replace the other.
