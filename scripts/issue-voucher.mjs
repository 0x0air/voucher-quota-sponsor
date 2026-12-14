// SPDX-License-Identifier: Apache-2.0
// Offline EIP-712 voucher issuer for VoucherQuotaSponsor (exact-calldata vouchers).
// Usage:
//   node scripts/issue-voucher.mjs --sender 0x... --target 0x... --data 0xa444f5e9... \
//        --max-gas 150000 --max-fee-gwei 10 --nonce 1 [--sponsor 0x...]
// Uses PRIVATE_KEY_DEPLOYER as the authorizer unless --key-env <NAME> is given.
import { ethers } from 'ethers';
import { CHAIN_ID, loadEnv, readDeployment, requireKey } from './lib/common.mjs';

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
  const callDataHash = ethers.keccak256(data);

  const domain = { name: 'VoucherQuotaSponsor', version: '1', chainId: Number(CHAIN_ID), verifyingContract: sponsor };
  const types = {
    Voucher: [
      { name: 'sender', type: 'address' },
      { name: 'target', type: 'address' },
      { name: 'selector', type: 'bytes4' },
      { name: 'maxGasLimit', type: 'uint64' },
      { name: 'maxFeePerGas', type: 'uint256' },
      { name: 'nonce', type: 'uint256' },
      { name: 'callDataHash', type: 'bytes32' },
    ],
  };
  const value = { sender, target, selector, maxGasLimit, maxFeePerGas, nonce, callDataHash };
  const digest = ethers.TypedDataEncoder.hash(domain, types, value);
  const signature = await signer.signTypedData(domain, types, value);
  const sig = ethers.Signature.from(signature);
  const payerData = ethers.solidityPacked(
    ['address', 'address', 'bytes4', 'uint64', 'uint256', 'uint256', 'bytes32', 'bytes32', 'bytes32', 'uint8'],
    [sender, target, selector, maxGasLimit, maxFeePerGas, nonce, callDataHash, sig.r, sig.s, sig.v]
  );

  console.log(
    JSON.stringify(
      {
        sponsor,
        authorizer: signer.address,
        domain,
        voucher: {
          sender,
          target,
          selector,
          maxGasLimit: maxGasLimit.toString(),
          maxFeePerGasWei: maxFeePerGas.toString(),
          nonce: nonce.toString(),
          callDataHash,
          data,
        },
        digest,
        signature,
        payerData,
        payerDataLength: ethers.dataLength(payerData),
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
