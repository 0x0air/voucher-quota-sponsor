// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {VoucherQuotaSponsor} from "../src/VoucherQuotaSponsor.sol";
import {ISponsor} from "../src/interfaces/ISponsor.sol";
import {MockSponsorRegistry} from "./mocks/MockSponsorRegistry.sol";

/// @notice Proves VoucherQuotaSponsor is reusable: a second, fully independent deployment with
/// different registry, owner, authorizer, caps, target and selector works end to end, and a
/// voucher is bound to one deployment by the EIP-712 domain separator.
contract ReusabilityTest is Test {
    VoucherQuotaSponsor internal sponsorA;
    VoucherQuotaSponsor internal sponsorB;
    VoucherQuotaSponsor internal sponsorOther;
    MockSponsorRegistry internal registryA;
    MockSponsorRegistry internal registryB;

    address internal constant OWNER_A = address(0xA11CE0);
    address internal constant OWNER_B = address(0xBEEF01);
    uint256 internal constant AUTH_A_PK = 0xA11CE;
    uint256 internal constant AUTH_B_PK = 0xB0B;
    address internal authA;
    address internal authB;

    address internal constant SENDER = address(0x5E4D);
    address internal constant OTHER_SENDER = address(0x07E4);

    address internal constant TARGET_A = address(0x1000000000000000000000000000000000000001);
    address internal constant TARGET_B = address(0x2000000000000000000000000000000000000002);
    bytes4 internal constant SELECTOR_A = bytes4(0x12345678);
    bytes4 internal constant SELECTOR_B = bytes4(keccak256("ping()"));

    uint64 internal constant CAP_GAS_A = 200_000;
    uint256 internal constant CAP_FEE_A = 10 gwei;
    uint64 internal constant CAP_GAS_B = 50_000;
    uint256 internal constant CAP_FEE_B = 3 gwei;
    uint256 internal constant BUDGET = 0.01 ether;

    function setUp() public {
        authA = vm.addr(AUTH_A_PK);
        authB = vm.addr(AUTH_B_PK);
        registryA = new MockSponsorRegistry();
        registryB = new MockSponsorRegistry();

        sponsorA = new VoucherQuotaSponsor(address(registryA), OWNER_A, authA, CAP_GAS_A, CAP_FEE_A);
        sponsorB = new VoucherQuotaSponsor(address(registryB), OWNER_B, authB, CAP_GAS_B, CAP_FEE_B);
        sponsorOther = new VoucherQuotaSponsor(address(registryB), OWNER_B, authB, CAP_GAS_B, CAP_FEE_B);

        vm.startPrank(OWNER_A);
        sponsorA.setTargetSelector(TARGET_A, SELECTOR_A, true);
        sponsorA.grantBudget(SENDER, BUDGET);
        vm.stopPrank();

        vm.startPrank(OWNER_B);
        sponsorB.setTargetSelector(TARGET_B, SELECTOR_B, true);
        sponsorB.grantBudget(SENDER, BUDGET);
        sponsorOther.setTargetSelector(TARGET_B, SELECTOR_B, true);
        sponsorOther.grantBudget(SENDER, BUDGET);
        vm.stopPrank();
    }

    function _dataB() internal pure returns (bytes memory) {
        return abi.encodeWithSelector(SELECTOR_B);
    }

    function _voucherFor(
        VoucherQuotaSponsor sp,
        address sender,
        address target,
        bytes4 selector,
        bytes memory data,
        uint64 maxGas,
        uint256 maxFee,
        uint256 nonce,
        uint256 pk
    ) internal view returns (bytes memory) {
        bytes32 callDataHash = keccak256(data);
        bytes32 structHash =
            keccak256(abi.encode(sp.VOUCHER_TYPEHASH(), sender, target, selector, maxGas, maxFee, nonce, callDataHash));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", sp.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(sender, target, selector, maxGas, maxFee, nonce, callDataHash, r, s, v);
    }

    function _ctx(
        address sender,
        address target,
        bytes memory data,
        uint64 gasLimit,
        uint256 maxFee,
        bytes memory payerData
    ) internal view returns (ISponsor.PaymentContext memory) {
        ISponsor.Call[] memory calls = new ISponsor.Call[](1);
        calls[0] = ISponsor.Call({to: target, value: 0, data: data});
        return ISponsor.PaymentContext({
            chainId: block.chainid,
            sender: sender,
            nonce: 0,
            gasLimit: gasLimit,
            maxFeePerGas: maxFee,
            effectivePriorityFeePerGas: 0,
            calls: calls,
            payerData: payerData
        });
    }

    function test_DomainSeparatorsDifferAcrossDeployments() public view {
        assertNotEq(sponsorA.DOMAIN_SEPARATOR(), sponsorB.DOMAIN_SEPARATOR());
        assertNotEq(sponsorB.DOMAIN_SEPARATOR(), sponsorOther.DOMAIN_SEPARATOR());
    }

    function test_SecondDeployment_DifferentConfigAndAuthorizer() public {
        bytes memory dataB = _dataB();
        bytes memory v1 = _voucherFor(sponsorB, SENDER, TARGET_B, SELECTOR_B, dataB, CAP_GAS_B, CAP_FEE_B, 1, AUTH_B_PK);
        ISponsor.PaymentContext memory ctx = _ctx(SENDER, TARGET_B, dataB, CAP_GAS_B, CAP_FEE_B, v1);

        vm.prank(SENDER);
        assertTrue(sponsorB.willPay(ctx));
        assertEq(sponsorB.remainingBudgetWei(SENDER), BUDGET - uint256(CAP_GAS_B) * CAP_FEE_B);
        assertTrue(sponsorB.voucherUsed(SENDER, 1));

        // Replay of the same nonce is declined.
        vm.prank(SENDER);
        assertFalse(sponsorB.willPay(ctx));

        // Cross-sender use of the same voucher is declined.
        vm.prank(OTHER_SENDER);
        assertFalse(sponsorB.willPay(ctx));

        // A voucher signed by the other deployment's authorizer is rejected.
        bytes memory wrongAuth =
            _voucherFor(sponsorB, SENDER, TARGET_B, SELECTOR_B, dataB, CAP_GAS_B, CAP_FEE_B, 2, AUTH_A_PK);
        ISponsor.PaymentContext memory ctxWrong = _ctx(SENDER, TARGET_B, dataB, CAP_GAS_B, CAP_FEE_B, wrongAuth);
        vm.prank(SENDER);
        assertFalse(sponsorB.willPay(ctxWrong));

        // The second owner can lower the policy caps independently.
        vm.prank(OWNER_B);
        sponsorB.setLimits(40_000, CAP_FEE_B);

        // Over the new policy cap -> declined.
        bytes memory v2 = _voucherFor(sponsorB, SENDER, TARGET_B, SELECTOR_B, dataB, CAP_GAS_B, CAP_FEE_B, 2, AUTH_B_PK);
        ISponsor.PaymentContext memory overPolicy = _ctx(SENDER, TARGET_B, dataB, 45_000, CAP_FEE_B, v2);
        vm.prank(SENDER);
        assertFalse(sponsorB.willPay(overPolicy));

        // Within the policy cap but over the voucher's own maxGasLimit -> declined.
        bytes memory v3 = _voucherFor(sponsorB, SENDER, TARGET_B, SELECTOR_B, dataB, 20_000, CAP_FEE_B, 3, AUTH_B_PK);
        ISponsor.PaymentContext memory overVoucher = _ctx(SENDER, TARGET_B, dataB, 25_000, CAP_FEE_B, v3);
        vm.prank(SENDER);
        assertFalse(sponsorB.willPay(overVoucher));

        // Within both caps -> approved; the declined attempt did not consume nonce 3.
        bytes memory v4 = _voucherFor(sponsorB, SENDER, TARGET_B, SELECTOR_B, dataB, 30_000, CAP_FEE_B, 3, AUTH_B_PK);
        ISponsor.PaymentContext memory okCtx = _ctx(SENDER, TARGET_B, dataB, 25_000, CAP_FEE_B, v4);
        vm.prank(SENDER);
        assertTrue(sponsorB.willPay(okCtx));
        assertTrue(sponsorB.voucherUsed(SENDER, 3));
    }

    function test_VoucherCannotBeReplayedOnAnotherDeployment() public {
        bytes memory dataB = _dataB();
        bytes memory v = _voucherFor(sponsorB, SENDER, TARGET_B, SELECTOR_B, dataB, CAP_GAS_B, CAP_FEE_B, 1, AUTH_B_PK);
        ISponsor.PaymentContext memory ctx = _ctx(SENDER, TARGET_B, dataB, CAP_GAS_B, CAP_FEE_B, v);

        // Same owner, authorizer, caps, target and selector — only the contract address differs.
        vm.prank(SENDER);
        assertFalse(sponsorOther.willPay(ctx));
        assertEq(sponsorOther.remainingBudgetWei(SENDER), BUDGET);
        assertFalse(sponsorOther.voucherUsed(SENDER, 1));

        // The same voucher is valid only on the contract it was signed for.
        vm.prank(SENDER);
        assertTrue(sponsorB.willPay(ctx));
    }

    function test_VoucherForOneDeploymentRejectedOnTheOther() public {
        bytes memory dataA = abi.encodeWithSelector(SELECTOR_A, uint256(7));
        bytes memory vA = _voucherFor(sponsorA, SENDER, TARGET_A, SELECTOR_A, dataA, CAP_GAS_A, CAP_FEE_A, 1, AUTH_A_PK);

        // sponsorB does not allow TARGET_A, so the call is declined before the voucher is even read.
        ISponsor.PaymentContext memory ctx = _ctx(SENDER, TARGET_A, dataA, 100_000, CAP_FEE_A, vA);
        vm.prank(SENDER);
        assertFalse(sponsorB.willPay(ctx));

        // The same context is valid on sponsorA.
        vm.prank(SENDER);
        assertTrue(sponsorA.willPay(ctx));
    }
}
