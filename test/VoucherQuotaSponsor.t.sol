// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {VoucherQuotaSponsor} from "../src/VoucherQuotaSponsor.sol";
import {ISponsor} from "../src/interfaces/ISponsor.sol";
import {MockSponsorRegistry} from "./mocks/MockSponsorRegistry.sol";

contract VoucherQuotaSponsorTest is Test {
    event Sponsored(
        address indexed sender,
        address indexed target,
        bytes4 indexed selector,
        uint64 nonce,
        uint256 reservedWei,
        uint256 remainingWei,
        uint256 voucherNonce,
        bool voucherChecked
    );

    VoucherQuotaSponsor internal sponsor;
    MockSponsorRegistry internal registry;

    receive() external payable {}

    uint256 internal constant AUTHORIZER_PK = 0xA11CE;
    address internal authorizer;

    address internal constant ALICE = address(0xA11);
    address internal constant BOB = address(0xB0B);
    address internal constant CAROL = address(0xCAFE);

    address internal constant TARGET = address(0x1000000000000000000000000000000000000001);
    address internal constant TARGET2 = address(0x1000000000000000000000000000000000000002);
    address internal constant OTHER = address(0x2000000000000000000000000000000000000002);

    bytes4 internal constant SELECTOR = bytes4(0x12345678);
    bytes4 internal constant SELECTOR2 = bytes4(0x87654321);

    uint64 internal constant MAX_GAS = 200_000;
    uint256 internal constant MAX_FEE = 10 gwei;
    uint256 internal constant BUDGET = 0.01 ether;

    uint256 internal constant SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    function setUp() public {
        vm.deal(address(this), 100 ether);
        authorizer = vm.addr(AUTHORIZER_PK);
        registry = new MockSponsorRegistry();
        sponsor = new VoucherQuotaSponsor(address(registry), address(this), authorizer, MAX_GAS, MAX_FEE);
        sponsor.setTargetSelector(TARGET, SELECTOR, true);
        sponsor.setTargetSelector(TARGET2, SELECTOR2, true);
        sponsor.grantBudget(ALICE, BUDGET);
        sponsor.grantBudget(BOB, BUDGET);
        sponsor.grantBudget(CAROL, BUDGET);
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    function _data(bytes4 selector) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(selector, uint256(1));
    }

    function _ctx(
        address sender,
        address target,
        bytes memory data,
        uint256 value,
        uint64 gasLimit,
        uint256 maxFee,
        bytes memory payerData
    ) internal view returns (ISponsor.PaymentContext memory ctx) {
        ISponsor.Call[] memory calls = new ISponsor.Call[](1);
        calls[0] = ISponsor.Call({to: target, value: value, data: data});
        ctx = ISponsor.PaymentContext({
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

    function _voucher(
        address sender,
        address target,
        bytes4 selector,
        uint64 maxGas,
        uint256 maxFee,
        uint256 nonce,
        uint256 pk
    ) internal view returns (bytes memory) {
        return _voucherForData(sender, target, selector, _data(selector), maxGas, maxFee, nonce, pk);
    }

    function _voucherForData(
        address sender,
        address target,
        bytes4 selector,
        bytes memory callData,
        uint64 maxGas,
        uint256 maxFee,
        uint256 nonce,
        uint256 pk
    ) internal view returns (bytes memory) {
        bytes32 callDataHash = keccak256(callData);
        bytes32 structHash = keccak256(
            abi.encode(sponsor.VOUCHER_TYPEHASH(), sender, target, selector, maxGas, maxFee, nonce, callDataHash)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", sponsor.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(sender, target, selector, maxGas, maxFee, nonce, callDataHash, r, s, v);
    }

    function _voucherDigest(
        address sender,
        address target,
        bytes4 selector,
        uint64 maxGas,
        uint256 maxFee,
        uint256 nonce,
        bytes memory callData
    ) internal view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(sponsor.VOUCHER_TYPEHASH(), sender, target, selector, maxGas, maxFee, nonce, keccak256(callData))
        );
        return keccak256(abi.encodePacked("\x19\x01", sponsor.DOMAIN_SEPARATOR(), structHash));
    }

    function _validCtx(address sender, uint256 voucherNonce) internal view returns (ISponsor.PaymentContext memory) {
        bytes memory payerData = _voucher(sender, TARGET, SELECTOR, MAX_GAS, MAX_FEE, voucherNonce, AUTHORIZER_PK);
        return _ctx(sender, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, payerData);
    }

    // ------------------------------------------------------------------
    // Direct mode (voucherRequired = false)
    // ------------------------------------------------------------------

    function test_DirectMode_ApproveAndReserve() public {
        sponsor.setVoucherRequired(false);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, "");

        vm.prank(ALICE);
        assertTrue(sponsor.willPay(ctx));

        uint256 reserve = uint256(100_000) * MAX_FEE;
        assertEq(sponsor.remainingBudgetWei(ALICE), BUDGET - reserve);
        assertFalse(sponsor.voucherUsed(ALICE, 0));
    }

    function test_Decline_SenderMismatch() public {
        sponsor.setVoucherRequired(false);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, "");

        vm.prank(BOB);
        assertFalse(sponsor.willPay(ctx));
        assertEq(sponsor.remainingBudgetWei(ALICE), BUDGET);
        assertEq(sponsor.remainingBudgetWei(BOB), BUDGET);
    }

    function test_Decline_WrongTarget() public {
        sponsor.setVoucherRequired(false);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, OTHER, _data(SELECTOR), 0, 100_000, MAX_FEE, "");

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
        assertEq(sponsor.remainingBudgetWei(ALICE), BUDGET);
    }

    function test_Decline_SelectorNotAllowed() public {
        sponsor.setVoucherRequired(false);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR2), 0, 100_000, MAX_FEE, "");

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
    }

    function test_Decline_NonZeroValue() public {
        sponsor.setVoucherRequired(false);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR), 1, 100_000, MAX_FEE, "");

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
    }

    function test_Decline_ShortCalldata() public {
        sponsor.setVoucherRequired(false);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, hex"123456", 0, 100_000, MAX_FEE, "");

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
    }

    function test_Decline_GasLimitTooHigh() public {
        sponsor.setVoucherRequired(false);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, MAX_GAS + 1, MAX_FEE, "");

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
    }

    function test_Decline_MaxFeeTooHigh() public {
        sponsor.setVoucherRequired(false);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE + 1, "");

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
    }

    function test_Decline_InsufficientBudget() public {
        sponsor.setVoucherRequired(false);
        address dave = address(0xDA7E);
        sponsor.grantBudget(dave, 0.001 ether);
        // 100,000 * 10 gwei = 0.001 ether; ask for one wei more than the budget covers.
        ISponsor.PaymentContext memory ctx = _ctx(dave, TARGET, _data(SELECTOR), 0, 100_001, MAX_FEE, "");

        vm.prank(dave);
        assertFalse(sponsor.willPay(ctx));
        assertEq(sponsor.remainingBudgetWei(dave), 0.001 ether);
    }

    function test_Decline_Paused() public {
        sponsor.setVoucherRequired(false);
        sponsor.setPaused(true);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, "");

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
        sponsor.setPaused(false);
        vm.prank(ALICE);
        assertTrue(sponsor.willPay(ctx));
    }

    function test_Decline_MultipleCalls() public {
        sponsor.setVoucherRequired(false);
        ISponsor.Call[] memory calls = new ISponsor.Call[](2);
        calls[0] = ISponsor.Call({to: TARGET, value: 0, data: _data(SELECTOR)});
        calls[1] = ISponsor.Call({to: TARGET, value: 0, data: _data(SELECTOR)});
        ISponsor.PaymentContext memory ctx = ISponsor.PaymentContext({
            chainId: block.chainid,
            sender: ALICE,
            nonce: 0,
            gasLimit: 100_000,
            maxFeePerGas: MAX_FEE,
            effectivePriorityFeePerGas: 0,
            calls: calls,
            payerData: ""
        });

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
    }

    // ------------------------------------------------------------------
    // Voucher mode
    // ------------------------------------------------------------------

    function test_Voucher_Approve() public {
        ISponsor.PaymentContext memory ctx = _validCtx(ALICE, 7);

        vm.prank(ALICE);
        assertTrue(sponsor.willPay(ctx));

        assertTrue(sponsor.voucherUsed(ALICE, 7));
        assertEq(sponsor.remainingBudgetWei(ALICE), BUDGET - uint256(100_000) * MAX_FEE);
    }

    function test_Voucher_ReplayDeclined() public {
        ISponsor.PaymentContext memory ctx = _validCtx(ALICE, 7);

        vm.prank(ALICE);
        assertTrue(sponsor.willPay(ctx));
        uint256 remainingAfterFirst = sponsor.remainingBudgetWei(ALICE);

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
        assertEq(sponsor.remainingBudgetWei(ALICE), remainingAfterFirst);
    }

    function test_Voucher_CrossSenderDeclined() public {
        bytes memory voucher = _voucher(ALICE, TARGET, SELECTOR, MAX_GAS, MAX_FEE, 7, AUTHORIZER_PK);
        ISponsor.PaymentContext memory ctx = _ctx(CAROL, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, voucher);

        vm.prank(CAROL);
        assertFalse(sponsor.willPay(ctx));
        assertFalse(sponsor.voucherUsed(ALICE, 7));
        assertFalse(sponsor.voucherUsed(CAROL, 7));
        assertEq(sponsor.remainingBudgetWei(CAROL), BUDGET);
    }

    function test_Voucher_WrongSignerDeclined() public {
        bytes memory voucher = _voucher(ALICE, TARGET, SELECTOR, MAX_GAS, MAX_FEE, 7, 0xB0B);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, voucher);

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
    }

    function test_Voucher_TamperedTargetDeclined() public {
        bytes memory voucher = _voucher(ALICE, TARGET, SELECTOR, MAX_GAS, MAX_FEE, 7, AUTHORIZER_PK);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET2, _data(SELECTOR2), 0, 100_000, MAX_FEE, voucher);

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
    }

    function test_Voucher_TamperedSelectorDeclined() public {
        sponsor.setTargetSelector(TARGET, SELECTOR2, true);
        bytes memory voucher = _voucher(ALICE, TARGET, SELECTOR, MAX_GAS, MAX_FEE, 7, AUTHORIZER_PK);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR2), 0, 100_000, MAX_FEE, voucher);

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
    }

    function test_Voucher_GasExceedsVoucherMaxDeclined() public {
        bytes memory voucher = _voucher(ALICE, TARGET, SELECTOR, 90_000, MAX_FEE, 7, AUTHORIZER_PK);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, voucher);

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
    }

    function test_Voucher_FeeExceedsVoucherMaxDeclined() public {
        bytes memory voucher = _voucher(ALICE, TARGET, SELECTOR, MAX_GAS, 5 gwei, 7, AUTHORIZER_PK);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, voucher);

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
    }

    function test_Voucher_MalformedPayerDataDeclined() public {
        sponsor.setVoucherRequired(true);
        ISponsor.PaymentContext memory ctxEmpty = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, "");
        ISponsor.PaymentContext memory ctxShort =
            _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, new bytes(212));
        ISponsor.PaymentContext memory ctxLong =
            _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, new bytes(214));
        ISponsor.PaymentContext memory ctxZeros =
            _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, new bytes(213));

        vm.startPrank(ALICE);
        assertFalse(sponsor.willPay(ctxEmpty));
        assertFalse(sponsor.willPay(ctxShort));
        assertFalse(sponsor.willPay(ctxLong));
        assertFalse(sponsor.willPay(ctxZeros));
        vm.stopPrank();
    }

    function test_Voucher_HighSRejected() public {
        bytes memory callData = _data(SELECTOR);
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(AUTHORIZER_PK, _voucherDigest(ALICE, TARGET, SELECTOR, MAX_GAS, MAX_FEE, 8, callData));

        {
            bytes memory bad = abi.encodePacked(
                ALICE,
                TARGET,
                SELECTOR,
                MAX_GAS,
                MAX_FEE,
                uint256(8),
                keccak256(callData),
                r,
                bytes32(SECP256K1_N - uint256(s)),
                v == 27 ? uint8(28) : uint8(27)
            );
            assertEq(bad.length, 213);
            ISponsor.PaymentContext memory badCtx = _ctx(ALICE, TARGET, callData, 0, 100_000, MAX_FEE, bad);
            vm.prank(ALICE);
            assertFalse(sponsor.willPay(badCtx));
            assertFalse(sponsor.voucherUsed(ALICE, 8));
        }

        // Sanity: the same voucher with the canonical low-s signature is accepted, proving the
        // rejection above is the low-s rule and not a malformed layout.
        {
            bytes memory good =
                abi.encodePacked(ALICE, TARGET, SELECTOR, MAX_GAS, MAX_FEE, uint256(8), keccak256(callData), r, s, v);
            ISponsor.PaymentContext memory goodCtx = _ctx(ALICE, TARGET, callData, 0, 100_000, MAX_FEE, good);
            vm.prank(ALICE);
            assertTrue(sponsor.willPay(goodCtx));
            assertTrue(sponsor.voucherUsed(ALICE, 8));
        }
    }

    // ------------------------------------------------------------------
    // Fuzz
    // ------------------------------------------------------------------

    function testFuzz_MalformedPayerDataNeverReverts(bytes calldata payerData) public {
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, payerData);
        vm.prank(ALICE);
        sponsor.willPay(ctx); // must not revert for any payerData length/content
    }

    function testFuzz_DeclineNeverMovesBudget(uint64 gasLimit, uint256 maxFee) public {
        sponsor.setVoucherRequired(false);
        // Wrong target guarantees a decline regardless of the fuzzed fields.
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, OTHER, _data(SELECTOR), 0, gasLimit, maxFee, "");

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
        assertEq(sponsor.remainingBudgetWei(ALICE), BUDGET);
    }

    // ------------------------------------------------------------------
    // Parallel-execution safety: writes are sender-scoped and disjoint
    // ------------------------------------------------------------------

    function test_ParallelWriteSetsAreDisjoint() public {
        ISponsor.PaymentContext memory ctxA = _validCtx(ALICE, 11);
        ISponsor.PaymentContext memory ctxB = _validCtx(BOB, 12);

        vm.record();
        vm.prank(ALICE);
        assertTrue(sponsor.willPay(ctxA));
        (, bytes32[] memory writesA) = vm.accesses(address(sponsor));

        vm.record();
        vm.prank(BOB);
        assertTrue(sponsor.willPay(ctxB));
        (, bytes32[] memory writesB) = vm.accesses(address(sponsor));

        assertGt(writesA.length, 0, "no writes recorded");
        assertEq(writesA.length, 2, "expected exactly budget + voucher nonce slots");
        assertEq(writesB.length, 2, "expected exactly budget + voucher nonce slots");
        // Storage layout: remainingBudgetWei = slot 5, voucherUsed = slot 7.
        // Prove the writes are exactly the per-sender mapping slots and nothing shared.
        bytes32 aBudget = keccak256(abi.encode(ALICE, uint256(5)));
        bytes32 aVoucher = keccak256(abi.encode(uint256(11), keccak256(abi.encode(ALICE, uint256(7)))));
        bytes32 bBudget = keccak256(abi.encode(BOB, uint256(5)));
        bytes32 bVoucher = keccak256(abi.encode(uint256(12), keccak256(abi.encode(BOB, uint256(7)))));
        assertTrue(
            (writesA[0] == aBudget && writesA[1] == aVoucher) || (writesA[0] == aVoucher && writesA[1] == aBudget),
            "unexpected A write slots"
        );
        assertTrue(
            (writesB[0] == bBudget && writesB[1] == bVoucher) || (writesB[0] == bVoucher && writesB[1] == bBudget),
            "unexpected B write slots"
        );
        for (uint256 i = 0; i < writesA.length; i++) {
            for (uint256 j = 0; j < writesB.length; j++) {
                assertTrue(writesA[i] != writesB[j], "sender write sets overlap");
            }
        }
    }

    // ------------------------------------------------------------------
    // Admin / registry helpers
    // ------------------------------------------------------------------

    function test_Admin_OnlyOwner() public {
        vm.prank(ALICE);
        vm.expectRevert(VoucherQuotaSponsor.NotOwner.selector);
        sponsor.setTargetSelector(TARGET, SELECTOR2, true);

        vm.prank(ALICE);
        vm.expectRevert(VoucherQuotaSponsor.NotOperator.selector);
        sponsor.grantBudget(address(0xDEAD), 1 ether);
    }

    function test_GrantBudget_IsOneTime() public {
        sponsor.grantBudget(ALICE, 123 ether);
        assertEq(sponsor.remainingBudgetWei(ALICE), BUDGET);
    }

    function test_TopUp_IsIdempotentPerBatch() public {
        bytes32 batch = keccak256("batch-1");
        sponsor.topUp(batch, ALICE, 1 ether);
        assertEq(sponsor.remainingBudgetWei(ALICE), BUDGET + 1 ether);
        sponsor.topUp(batch, ALICE, 5 ether);
        assertEq(sponsor.remainingBudgetWei(ALICE), BUDGET + 1 ether);
    }

    function test_Registry_FundAndLockAndCap() public {
        sponsor.setVaultMaxGasPrice(10 gwei);
        assertEq(registry.maxGasPriceOf(address(sponsor)), 10 gwei);

        sponsor.fundAndLock{value: 2 ether}();
        assertEq(registry.lockedBalanceOf(address(sponsor)), 2 ether);
    }

    // ------------------------------------------------------------------
    // Additional boundary / admin tests
    // ------------------------------------------------------------------

    function test_Decline_WrongChainId() public {
        sponsor.setVoucherRequired(false);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, "");
        ctx.chainId = block.chainid + 1;

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
        assertEq(sponsor.remainingBudgetWei(ALICE), BUDGET);
    }

    function test_Approve_ExactCaps() public {
        bytes memory payerData = _voucher(ALICE, TARGET, SELECTOR, MAX_GAS, MAX_FEE, 9, AUTHORIZER_PK);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, MAX_GAS, MAX_FEE, payerData);

        vm.prank(ALICE);
        assertTrue(sponsor.willPay(ctx));
        assertEq(sponsor.remainingBudgetWei(ALICE), BUDGET - uint256(MAX_GAS) * MAX_FEE);
    }

    function test_Voucher_SameNonceDifferentSenders() public {
        bytes memory vA = _voucher(ALICE, TARGET, SELECTOR, MAX_GAS, MAX_FEE, 42, AUTHORIZER_PK);
        bytes memory vB = _voucher(BOB, TARGET, SELECTOR, MAX_GAS, MAX_FEE, 42, AUTHORIZER_PK);
        ISponsor.PaymentContext memory ctxA = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, vA);
        ISponsor.PaymentContext memory ctxB = _ctx(BOB, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, vB);

        vm.prank(ALICE);
        assertTrue(sponsor.willPay(ctxA));
        vm.prank(BOB);
        assertTrue(sponsor.willPay(ctxB));
        assertTrue(sponsor.voucherUsed(ALICE, 42));
        assertTrue(sponsor.voucherUsed(BOB, 42));
    }

    function test_Voucher_NonceZeroWorks() public {
        ISponsor.PaymentContext memory ctx = _validCtx(ALICE, 0);

        vm.prank(ALICE);
        assertTrue(sponsor.willPay(ctx));
        assertTrue(sponsor.voucherUsed(ALICE, 0));
    }

    function test_DirectMode_IgnoresMalformedPayerData() public {
        sponsor.setVoucherRequired(false);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, hex"deadbeef");

        vm.prank(ALICE);
        assertTrue(sponsor.willPay(ctx));
    }

    function test_Event_SponsoredFields() public {
        ISponsor.PaymentContext memory ctx = _validCtx(ALICE, 7);
        uint256 reserve = uint256(100_000) * MAX_FEE;

        vm.expectEmit(true, true, true, true, address(sponsor));
        emit Sponsored(ALICE, TARGET, SELECTOR, 0, reserve, BUDGET - reserve, 7, true);
        vm.prank(ALICE);
        assertTrue(sponsor.willPay(ctx));
    }

    function test_Pause_OperatorCanPauseButNotUnpause() public {
        address op = address(0x0B0);
        sponsor.setOperator(op);

        vm.prank(op);
        sponsor.setPaused(true);
        assertTrue(sponsor.paused());

        vm.prank(op);
        vm.expectRevert(VoucherQuotaSponsor.NotOwner.selector);
        sponsor.setPaused(false);

        sponsor.setPaused(false);
        assertFalse(sponsor.paused());
    }

    function test_Registry_ExitFlow() public {
        sponsor.fundAndLock{value: 1 ether}();
        sponsor.requestVaultExit();
        (uint256 amount,) = registry.withdrawalOf(address(sponsor));
        assertEq(amount, 1 ether);

        vm.roll(block.number + 256);
        uint256 before = address(this).balance;
        sponsor.claimVaultExit();
        assertEq(address(this).balance, before + 1 ether);
        assertEq(registry.lockedBalanceOf(address(sponsor)), 0);
    }

    // ------------------------------------------------------------------
    // Exact-calldata vouchers, ownership, operator matrix, extra edges
    // ------------------------------------------------------------------

    function test_Voucher_WrongCalldataDeclined() public {
        bytes memory data1 = _data(SELECTOR); // selector + uint256(1)
        bytes memory data2 = abi.encodeWithSelector(SELECTOR, uint256(2));
        bytes memory voucher = _voucherForData(ALICE, TARGET, SELECTOR, data1, MAX_GAS, MAX_FEE, 7, AUTHORIZER_PK);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, data2, 0, 100_000, MAX_FEE, voucher);

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
        assertEq(sponsor.remainingBudgetWei(ALICE), BUDGET);
        assertFalse(sponsor.voucherUsed(ALICE, 7));
    }

    function test_Approve_FourByteCalldata() public {
        bytes memory bare = abi.encodePacked(SELECTOR);
        bytes memory voucher = _voucherForData(ALICE, TARGET, SELECTOR, bare, MAX_GAS, MAX_FEE, 8, AUTHORIZER_PK);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, bare, 0, 100_000, MAX_FEE, voucher);

        vm.prank(ALICE);
        assertTrue(sponsor.willPay(ctx));
        assertTrue(sponsor.voucherUsed(ALICE, 8));
    }

    function test_Decline_EffectivePriorityFeeTooHigh() public {
        sponsor.setVoucherRequired(false);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, "");
        ctx.effectivePriorityFeePerGas = MAX_FEE + 1;

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
        assertEq(sponsor.remainingBudgetWei(ALICE), BUDGET);
    }

    function test_Decline_GasLimitZero() public {
        sponsor.setVoucherRequired(false);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 0, MAX_FEE, "");

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
    }

    function test_Decline_ZeroCalls() public {
        sponsor.setVoucherRequired(false);
        ISponsor.Call[] memory calls = new ISponsor.Call[](0);
        ISponsor.PaymentContext memory ctx = ISponsor.PaymentContext({
            chainId: block.chainid,
            sender: ALICE,
            nonce: 0,
            gasLimit: 100_000,
            maxFeePerGas: MAX_FEE,
            effectivePriorityFeePerGas: 0,
            calls: calls,
            payerData: ""
        });

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
    }

    function test_Voucher_InsufficientBudgetDoesNotConsumeNonce() public {
        address dave = address(0xDA7E);
        sponsor.grantBudget(dave, 0.0005 ether);
        bytes memory voucher = _voucher(dave, TARGET, SELECTOR, MAX_GAS, MAX_FEE, 5, AUTHORIZER_PK);
        ISponsor.PaymentContext memory ctx = _ctx(dave, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, voucher);

        vm.prank(dave);
        assertFalse(sponsor.willPay(ctx));
        assertFalse(sponsor.voucherUsed(dave, 5));

        sponsor.topUp(keccak256("topup-dave"), dave, 0.001 ether);
        vm.prank(dave);
        assertTrue(sponsor.willPay(ctx));
        assertTrue(sponsor.voucherUsed(dave, 5));
    }

    function test_AuthorizerRotation_OldVoucherInvalid() public {
        uint256 newPk = 0xBEEF;
        address newAuthorizer = vm.addr(newPk);
        bytes memory oldVoucher = _voucher(ALICE, TARGET, SELECTOR, MAX_GAS, MAX_FEE, 7, AUTHORIZER_PK);
        ISponsor.PaymentContext memory oldCtx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, oldVoucher);

        sponsor.setAuthorizer(newAuthorizer);
        vm.prank(ALICE);
        assertFalse(sponsor.willPay(oldCtx));

        bytes memory newVoucher = _voucher(ALICE, TARGET, SELECTOR, MAX_GAS, MAX_FEE, 7, newPk);
        ISponsor.PaymentContext memory newCtx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, newVoucher);
        vm.prank(ALICE);
        assertTrue(sponsor.willPay(newCtx));
    }

    function test_TransferOwnership_MovesOperatorAndRevokesOldOwner() public {
        address newOwner = address(0xBEEF);
        sponsor.transferOwnership(newOwner);
        assertEq(sponsor.owner(), newOwner);
        assertEq(sponsor.operator(), newOwner);

        vm.expectRevert(VoucherQuotaSponsor.NotOperator.selector);
        sponsor.grantBudget(address(0xD00D), 1 ether);

        vm.expectRevert(VoucherQuotaSponsor.NotOperator.selector);
        sponsor.setPaused(true);

        vm.prank(newOwner);
        sponsor.grantBudget(address(0xD00D), 1 ether);
        assertEq(sponsor.remainingBudgetWei(address(0xD00D)), 1 ether);
    }

    function test_TransferOwnership_ZeroReverts() public {
        vm.expectRevert(VoucherQuotaSponsor.ZeroAddress.selector);
        sponsor.transferOwnership(address(0));
    }

    function test_TransferOwnership_AuthorizerMustBeRotated() public {
        uint256 newPk = 0xBEEF;
        address newOwner = vm.addr(newPk);
        bytes memory oldVoucher = _voucher(ALICE, TARGET, SELECTOR, MAX_GAS, MAX_FEE, 7, AUTHORIZER_PK);
        ISponsor.PaymentContext memory oldCtx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, oldVoucher);

        sponsor.transferOwnership(newOwner);
        // Authorizer is an independent role: ownership transfer does not move it.
        assertEq(sponsor.authorizer(), authorizer);

        // New owner rotates the authorizer; the old authorizer's voucher then fails.
        vm.prank(newOwner);
        sponsor.setAuthorizer(newOwner);
        vm.prank(ALICE);
        assertFalse(sponsor.willPay(oldCtx));

        // A voucher signed by the new authorizer works.
        bytes memory newVoucher = _voucher(ALICE, TARGET, SELECTOR, MAX_GAS, MAX_FEE, 7, newPk);
        ISponsor.PaymentContext memory newCtx = _ctx(ALICE, TARGET, _data(SELECTOR), 0, 100_000, MAX_FEE, newVoucher);
        vm.prank(ALICE);
        assertTrue(sponsor.willPay(newCtx));
    }

    function test_GrantBudget_ZeroReverts() public {
        vm.expectRevert(VoucherQuotaSponsor.InvalidConfig.selector);
        sponsor.grantBudget(address(0xD00D), 0);
    }

    function test_Operator_Rights() public {
        address op = address(0x0B0);
        sponsor.setOperator(op);
        address user = address(0x05E);

        vm.startPrank(op);
        sponsor.grantBudget(user, 1 ether);
        sponsor.topUp(keccak256("op-topup"), user, 1 ether);
        sponsor.revokeBudget(user);
        sponsor.setPaused(true);
        vm.stopPrank();
        assertEq(sponsor.remainingBudgetWei(user), 0);
        assertTrue(sponsor.paused());

        vm.startPrank(op);
        vm.expectRevert(VoucherQuotaSponsor.NotOwner.selector);
        sponsor.setPaused(false);
        vm.expectRevert(VoucherQuotaSponsor.NotOwner.selector);
        sponsor.setTargetSelector(TARGET, SELECTOR2, true);
        vm.expectRevert(VoucherQuotaSponsor.NotOwner.selector);
        sponsor.setLimits(1, 1);
        vm.expectRevert(VoucherQuotaSponsor.NotOwner.selector);
        sponsor.setAuthorizer(address(0x1234));
        vm.stopPrank();
    }

    function test_Event_NoEventOnDecline() public {
        sponsor.setVoucherRequired(false);
        ISponsor.PaymentContext memory ctx = _ctx(ALICE, OTHER, _data(SELECTOR), 0, 100_000, MAX_FEE, "");
        vm.recordLogs();
        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
        assertEq(vm.getRecordedLogs().length, 0);
    }

    function test_Sweep_OnlyOwner() public {
        vm.deal(address(sponsor), 1 ether);
        vm.prank(ALICE);
        vm.expectRevert(VoucherQuotaSponsor.NotOwner.selector);
        sponsor.sweep(payable(ALICE));

        uint256 before = ALICE.balance;
        sponsor.sweep(payable(ALICE));
        assertEq(ALICE.balance, before + 1 ether);
    }
}
