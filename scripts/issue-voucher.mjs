// SPDX-License-Identifier: Apache-2.0
// Offline EIP-712 voucher issuer for VoucherQuotaSponsor (exact-calldata vouchers).
// Usage:
//   node scripts/issue-voucher.mjs --sender 0x... --target 0x... --data 0xa444f5e9... \
//        --max-gas 150000 --max-fee-gwei 10 --nonce 1 [--sponsor 0x...]
// Uses PRIVATE_KEY_DEPLOYER as the authorizer unless --key-env <NAME> is given.
import { ethers } from 'ethers';
import { CHAIN_ID, loadEnv, readDeployment, requireKey } from './lib/common.mjs';
import { signVoucher } from './lib/voucher.mjs';

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const env = loadEnv();
  const sponsor = arg('sponsor') || readDeployment().address;
  if (!ethers.isAddress(sponsor)) throw new Error('invalid sponsor address');
  const sender = ethers.getAddress(arg('sender'));
  const target = ethers.getAddress(arg('target'));
  const rawData = arg('data');
  if (!rawData) throw new Error('--data <calldata hex> is required');
  const data = ethers.hexlify(rawData);
  if (ethers.dataLength(data) < 4) throw new Error('calldata must be at least 4 bytes');
  const selector = data.slice(0, 10);
  const explicitSelector = arg('selector');
  if (explicitSelector && explicitSelector.toLowerCase() !== selector.toLowerCase()) {
    throw new Error('--selector does not match the first 4 bytes of --data');
  }
  const maxGasLimit = BigInt(arg('max-gas', '150000'));
  const maxFeePerGas = ethers.parseUnits(arg('max-fee-gwei', '10'), 'gwei');
  const nonce = BigInt(arg('nonce', '1'));
  const signer = new ethers.Wallet(requireKey(env, arg('key-env', 'PRIVATE_KEY_DEPLOYER')));

  const signed = await signVoucher({
    chainId: CHAIN_ID,
    verifyingContract: sponsor,
    signer,
    sender,
    target,
    selector,
    maxGasLimit,
    maxFeePerGas,
    nonce,
    data,
  });

  console.log(
    JSON.stringify(
      {
        sponsor,
        authorizer: signer.address,
        domain: signed.domain,
        voucher: {
          sender,
          target,
          selector,
          maxGasLimit: maxGasLimit.toString(),
          maxFeePerGasWei: maxFeePerGas.toString(),
          nonce: nonce.toString(),
          callDataHash: signed.value.callDataHash,
          data,
        },
        digest: signed.digest,
        signature: signed.signature,
        payerData: signed.payerData,
        payerDataLength: ethers.dataLength(signed.payerData),
      },
      null,
      2
    )
  );
}

main().catch((e) => {
  console.error('ISSUE VOUCHER FAILED:', String(e?.message || e).slice(0, 400));
  process.exit(1);
});
