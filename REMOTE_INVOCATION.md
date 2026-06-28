# Remote invocation rollout

Bench keeps capability discovery public while remote execution is disabled.
The gateway fails closed unless both conditions are true:

1. `REMOTE_INVOCATION_ENABLED` is exactly `"true"`.
2. An `EGRESS` fetch binding is present.

The binding requirement prevents a future flag change from silently falling
back to unrestricted global `fetch()`.

## Required Cloudflare egress

Use a Workers VPC network binding routed through Cloudflare Gateway. Workers
VPC is currently beta and free on all Workers plans. Ordinary Workers internet
egress has no bandwidth fee; normal Worker request/CPU charges still apply.
Dedicated static egress-IP policies are Enterprise-only, but Bench does not
require a dedicated IP for its deny-policy boundary.

The binding is checked into `wrangler.jsonc` with remote invocation still
disabled:

```jsonc
{
  "vpc_networks": [
    {
      "binding": "EGRESS",
      "network_id": "cf1:network",
      "remote": true
    }
  ]
}
```

The invocation handler calls `env.EGRESS.fetch()` exclusively. It never uses
global `fetch()` in production.

The remaining account-level prerequisite is to initialize/configure Cloudflare
Zero Trust Gateway and prove its DNS, network, and HTTP deny policies before
changing `REMOTE_INVOCATION_ENABLED`.

References:

- <https://developers.cloudflare.com/workers-vpc/>
- <https://developers.cloudflare.com/changelog/product/workers-vpc/>
- <https://developers.cloudflare.com/cloudflare-one/traffic-policies/>

## Gateway policy baseline

Before enabling the flag, verify Gateway denies:

- loopback, unspecified, RFC1918, carrier-grade NAT, link-local, multicast,
  benchmarking, documentation, and reserved IPv4/IPv6 destinations;
- cloud metadata endpoints such as `169.254.169.254`;
- internal/search-suffix hostnames and DNS responses resolving to private or
  reserved address space;
- non-HTTPS traffic and destination ports other than 443;
- redirects at the application layer (the gateway already sets
  `redirect: "manual"`).

Prefer an explicit destination allowlist during the first rollout. Expand it
only from reviewed publisher endpoints and Gateway logs.

## Rollout sequence

1. Configure the VPC network and Gateway deny policies.
2. Add the `EGRESS` binding and run `npx wrangler types`.
3. Deploy with `REMOTE_INVOCATION_ENABLED` still set to `"false"`.
4. Test `env.EGRESS.fetch()` against:
   - one allowed public HTTPS endpoint;
   - loopback and private addresses;
   - a hostname resolving to a private address;
   - redirect-to-private and DNS-rebinding test fixtures.
5. Confirm all denied requests appear in Gateway logs.
6. Set `REMOTE_INVOCATION_ENABLED` to `"true"` in a staging environment.
7. Exercise disabled, approval, allowlist, quota, timeout, oversized response,
   and idempotent replay paths.
8. Start production with a small endpoint allowlist and owner-funded quota.

Do not enable production forwarding based only on the literal-host validator.
That validator is defense in depth; Gateway is the DNS-aware enforcement
boundary.
