// SPDX-License-Identifier: Apache-2.0
// Shared EIP-712 voucher helpers for VoucherQuotaSponsor (exact-calldata vouchers, 213-byte payerData).
// Used by issue-voucher.mjs, decision-matrix.mjs and live-demo.mjs so the signing domain, type
// definition and byte layout live in exactly one place.
import { ethers } from 'ethers';

export const VOUCHER_DOMAIN_NAME = 'VoucherQuotaSponsor';
export const VOUCHER_DOMAIN_VERSION = '1';
export const PAYER_DATA_LENGTH = 213;

export const VOUCHER_TYPES = {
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

export function voucherDomain(chainId, verifyingContract) {
  const id = Number(chainId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('invalid chainId: ' + chainId);
  return {
    name: VOUCHER_DOMAIN_NAME,
    version: VOUCHER_DOMAIN_VERSION,
    chainId: id,
    verifyingContract: ethers.getAddress(verifyingContract),
  };
}

export function voucherValue({ sender, target, selector, maxGasLimit, maxFeePerGas, nonce, data }) {
  return {
    sender: ethers.getAddress(sender),
    target: ethers.getAddress(target),
    selector,
    maxGasLimit,
    maxFeePerGas,
    nonce,
    callDataHash: ethers.keccak256(data),
  };
}

function packPayerData(value, r, s, v) {
  const payerData = ethers.solidityPacked(
    ['address', 'address', 'bytes4', 'uint64', 'uint256', 'uint256', 'bytes32', 'bytes32', 'bytes32', 'uint8'],
    [
      value.sender,
      value.target,
      value.selector,
      value.maxGasLimit,
      value.maxFeePerGas,
      value.nonce,
      value.callDataHash,
      r,
      s,
      v,
    ]
  );
  if (ethers.dataLength(payerData) !== PAYER_DATA_LENGTH) {
    throw new Error('unexpected payerData length ' + ethers.dataLength(payerData));
  }
  return payerData;
}

/** Signs an exact-calldata voucher with the authorizer signer and returns the 213-byte payerData. */
export async function signVoucher({
  chainId,
  verifyingContract,
  signer,
  sender,
  target,
  selector,
  maxGasLimit,
  maxFeePerGas,
  nonce,
  data,
}) {
  const domain = voucherDomain(chainId, verifyingContract);
  const value = voucherValue({ sender, target, selector, maxGasLimit, maxFeePerGas, nonce, data });
  const digest = ethers.TypedDataEncoder.hash(domain, VOUCHER_TYPES, value);
  const signature = await signer.signTypedData(domain, VOUCHER_TYPES, value);
  const sig = ethers.Signature.from(signature);
  const payerData = packPayerData(value, sig.r, sig.s, sig.v);
  return { domain, value, digest, signature, payerData };
}

/** Decodes a 213-byte payerData payload into its fields (useful for tests and integrators). */
export function decodeVoucherPayerData(payerData) {
  const bytes = ethers.getBytes(payerData);
  if (bytes.length !== PAYER_DATA_LENGTH) {
    throw new Error('expected ' + PAYER_DATA_LENGTH + ' bytes, got ' + bytes.length);
  }
  const hex = ethers.hexlify(bytes).slice(2);
  return {
    sender: ethers.getAddress('0x' + hex.slice(0, 40)),
    target: ethers.getAddress('0x' + hex.slice(40, 80)),
    selector: '0x' + hex.slice(80, 88),
    maxGasLimit: BigInt('0x' + hex.slice(88, 104)),
    maxFeePerGas: BigInt('0x' + hex.slice(104, 168)),
    nonce: BigInt('0x' + hex.slice(168, 232)),
    callDataHash: '0x' + hex.slice(232, 296),
    r: '0x' + hex.slice(296, 360),
    s: '0x' + hex.slice(360, 424),
    v: parseInt(hex.slice(424, 426), 16),
  };
}
