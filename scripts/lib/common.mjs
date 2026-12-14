// SPDX-License-Identifier: Apache-2.0
// Shared helpers for the Atlantic deployment / live-demo scripts.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CHAIN_ID = 688689n;
export const RPC_HOST = 'atlantic.dplabs-internal.com';
export const EXPLORER = 'https://atlantic.pharosscan.xyz';

export const REGISTRY = ethers.getAddress('0x6971878d08a820dcd2ac83a879752788ade4f6c5');
export const REFERENCE_APP = ethers.getAddress('0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983');
export const RUN_SELECTOR = ethers.id('run(uint256)').slice(0, 10);
if (RUN_SELECTOR.toLowerCase() !== '0xa444f5e9') {
  throw new Error('unexpected run(uint256) selector: ' + RUN_SELECTOR);
}

export function loadEnv() {
  const out = {};
  const candidates = [
    process.env.PHAROS_ENV_FILE,
    path.join(ROOT, '.env'),
    path.join(ROOT, '..', '.env.voucher-quota-sponsor'),
  ].filter(Boolean);
  const p = candidates.find((c) => fs.existsSync(c));
  if (p) {
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return { ...out, ...process.env };
}

/** Only the official Atlantic RPC is allowed; everything else is rejected before any request. */
export function getRpcUrl(env) {
  const raw = String(env.PHAROS_RPC_URL || 'https://' + RPC_HOST).trim();
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('invalid PHAROS_RPC_URL');
  }
  if (u.protocol !== 'https:' || u.hostname !== RPC_HOST || u.username || u.password) {
    throw new Error('PHAROS_RPC_URL must be https://' + RPC_HOST);
  }
  return 'https://' + RPC_HOST + '/';
}

export function getProvider(env) {
  return new ethers.JsonRpcProvider(getRpcUrl(env));
}

/** Queries the real chain id from the RPC and refuses to continue on any other chain. */
export async function assertChain(provider) {
  const net = await provider.getNetwork();
  if (net.chainId !== CHAIN_ID) {
    throw new Error('unexpected chainId ' + net.chainId + ' (expected ' + CHAIN_ID + ')');
  }
  return net;
}

export function requireKey(env, name) {
  const raw = String(env[name] || '').trim();
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(raw)) throw new Error(name + ' is missing or invalid in .env');
  return raw.startsWith('0x') ? raw : '0x' + raw;
}

export function walletFor(env, name) {
  return new ethers.Wallet(requireKey(env, name), getProvider(env));
}

export function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

export function writeJson(rel, obj) {
  const p = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n');
}

export function readDeployment() {
  const p = path.join(ROOT, 'deployments', 'atlantic.json');
  if (!fs.existsSync(p)) throw new Error('deployments/atlantic.json not found; run npm run deploy first');
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function artifact() {
  return readJson('out/VoucherQuotaSponsor.sol/VoucherQuotaSponsor.json');
}

export function explorerTx(hash) {
  return EXPLORER + '/tx/' + hash;
}

export function fmt(v) {
  return ethers.formatEther(v);
}
