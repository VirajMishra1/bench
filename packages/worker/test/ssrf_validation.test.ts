import assert from "node:assert/strict";
import test from "node:test";
import { validateWebhookUrl } from "../src/agents_api";

const rejected = [
  ["invalid URL", "not a url", "valid URL"],
  ["empty URL", "", "valid URL"],
  ["plain HTTP", "http://hooks.example.com/path", "must be https"],
  ["FTP", "ftp://hooks.example.com/path", "must be https"],
  ["localhost", "https://localhost/hook", "private/link-local"],
  ["localhost subdomain", "https://api.localhost/hook", "private/link-local"],
  ["localhost trailing dot", "https://localhost./hook", "private/link-local"],
  ["localhost subdomain trailing dot", "https://api.localhost./hook", "private/link-local"],
  ["IPv4-mapped IPv6", "https://[::ffff:7f00:1]/hook", "private/link-local"],
  ["unspecified IPv4", "https://0.0.0.0/hook", "private/link-local"],
  ["loopback IPv4", "https://127.0.0.1/hook", "private/link-local"],
  ["short loopback IPv4", "https://127.1/hook", "private/link-local"],
  ["decimal loopback IPv4", "https://2130706433/hook", "private/link-local"],
  ["hex loopback IPv4", "https://0x7f000001/hook", "private/link-local"],
  ["10/8 private IPv4", "https://10.20.30.40/hook", "private/link-local"],
  ["172.16/12 lower bound", "https://172.16.0.1/hook", "private/link-local"],
  ["172.16/12 upper bound", "https://172.31.255.255/hook", "private/link-local"],
  ["192.168/16 private IPv4", "https://192.168.1.2/hook", "private/link-local"],
  ["link-local metadata IPv4", "https://169.254.169.254/latest", "private/link-local"],
  ["unspecified IPv6", "https://[::]/hook", "private/link-local"],
  ["loopback IPv6", "https://[::1]/hook", "private/link-local"],
  ["unique-local IPv6 fc00", "https://[fc00::1]/hook", "private/link-local"],
  ["unique-local IPv6 fd00", "https://[fd12::1]/hook", "private/link-local"],
  ["link-local IPv6", "https://[fe80::1]/hook", "private/link-local"],
] as const;

for (const [name, url, message] of rejected) {
  test(`SSRF guard rejects ${name}`, () => {
    assert.match(validateWebhookUrl(url) ?? "", new RegExp(message));
  });
}

const allowed = [
  ["Slack webhook", "https://hooks.slack.com/services/T000/B000/secret"],
  ["Discord webhook", "https://discord.com/api/webhooks/123/secret"],
  ["legacy Discord webhook", "https://discordapp.com/api/webhooks/123/secret"],
] as const;

for (const [name, url] of allowed) {
  test(`SSRF guard allows ${name}`, () => {
    assert.equal(validateWebhookUrl(url), null);
  });
}

const unsupportedProviders = [
  ["ordinary HTTPS webhook", "https://hooks.example.com/services/abc"],
  ["public IPv4", "https://8.8.8.8/hook"],
  ["address below 172.16/12", "https://172.15.255.255/hook"],
  ["address above 172.16/12", "https://172.32.0.1/hook"],
  ["address outside 192.168/16", "https://192.169.0.1/hook"],
  ["address outside link-local", "https://169.253.255.255/hook"],
] as const;

for (const [name, url] of unsupportedProviders) {
  test(`webhook allowlist rejects ${name}`, () => {
    assert.match(validateWebhookUrl(url) ?? "", /Slack or Discord/);
  });
}
