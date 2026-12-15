// SPDX-License-Identifier: Apache-2.0
// Offline unit tests for the shared EIP-712 voucher helper (no network, no private keys).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import {
  PAYER_DATA_LENGTH,
  VOUCHER_TYPES,
  decodeVoucherPayerData,
  signVoucher,
  voucherDomain,
  voucherValue,
} from '../../scripts/lib/voucher.mjs';

const SENDER = '0x1000000000000000000000000000000000000001';
const TARGET = '0x2000000000000000000000000000000000000002';
const SELECTOR = '0xa444f5e9';
const DATA = '0xa444f5e90000000000000000000000000000000000000000000000000000000000000001';
const MAX_GAS = 150000n;
const MAX_FEE = 10_000_000_000n;
const NONCE = 7n;
const CHAIN_ID = 688689;

test('signVoucher: 213-byte payerData round-trips through decode', async () => {
  const wallet = ethers.Wallet.createRandom();
  const signed = await signVoucher({
    chainId: CHAIN_ID,
    verifyingContract: TARGET,
    signer: wallet,
    sender: SENDER,
    target: TARGET,
    selector: SELECTOR,
    maxGasLimit: MAX_GAS,
    maxFeePerGas: MAX_FEE,
    nonce: NONCE,
    data: DATA,
  });

  assert.equal(ethers.dataLength(signed.payerData), PAYER_DATA_LENGTH);
  const decoded = decodeVoucherPayerData(signed.payerData);
  assert.equal(decoded.sender, ethers.getAddress(SENDER));
  assert.equal(decoded.target, ethers.getAddress(TARGET));
  assert.equal(decoded.selector, SELECTOR);
  assert.equal(decoded.maxGasLimit, MAX_GAS);
  assert.equal(decoded.maxFeePerGas, MAX_FEE);
  assert.equal(decoded.nonce, NONCE);
  assert.equal(decoded.callDataHash, ethers.keccak256(DATA));
  assert.ok(decoded.v === 27 || decoded.v === 28);

  // The EIP-712 signature recovers to the authorizer over the same typed data.
  const recovered = ethers.verifyTypedData(signed.domain, VOUCHER_TYPES, signed.value, signed.signature);
  assert.equal(recovered, wallet.address);
});

test('signVoucher: callDataHash binds calldata and domain binds verifyingContract', async () => {
  const wallet = ethers.Wallet.createRandom();
  const base = {
    chainId: CHAIN_ID,
    signer: wallet,
    sender: SENDER,
    target: TARGET,
    selector: SELECTOR,
    maxGasLimit: MAX_GAS,
    maxFeePerGas: MAX_FEE,
    nonce: NONCE,
  };
  const a = await signVoucher({ ...base, verifyingContract: TARGET, data: DATA });
  const b = await signVoucher({ ...base, verifyingContract: TARGET, data: DATA.slice(0, -1) + '2' });
  assert.notEqual(a.value.callDataHash, b.value.callDataHash);
  assert.notEqual(a.payerData, b.payerData);

  const other = await signVoucher({ ...base, verifyingContract: SENDER, data: DATA });
  assert.notEqual(voucherDomain(CHAIN_ID, TARGET).verifyingContract, other.domain.verifyingContract);
  assert.notEqual(a.digest, other.digest);
});

test('voucherValue and decode reject malformed inputs', () => {
  const value = voucherValue({
    sender: SENDER,
    target: TARGET,
    selector: SELECTOR,
    maxGasLimit: MAX_GAS,
    maxFeePerGas: MAX_FEE,
    nonce: NONCE,
    data: DATA,
  });
  assert.equal(value.callDataHash, ethers.keccak256(DATA));
  assert.throws(() => decodeVoucherPayerData('0x1234'), /expected 213 bytes/);
});
