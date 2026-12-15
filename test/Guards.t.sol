// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {VoucherQuotaSponsor} from "../src/VoucherQuotaSponsor.sol";
import {ISponsor} from "../src/interfaces/ISponsor.sol";
import {MockSponsorRegistry} from "./mocks/MockSponsorRegistry.sol";

/// @notice Always rejects native transfers, used to exercise the sweep failure path.
contract RejectingReceiver {
    receive() external payable {
        revert("reject");
    }
}

/// @notice Guard-path tests: zero-address and zero-value checks in the constructor and setters,
/// the reservation overflow guard, a zero-signer voucher, and a failed sweep.
contract GuardsTest is Test {
    VoucherQuotaSponsor internal sponsor;
    MockSponsorRegistry internal registry;

    uint256 internal constant AUTHORIZER_PK = 0xA11CE;
    address internal authorizer;
    address internal constant ALICE = address(0xA11);
    address internal constant TARGET = address(0x1000000000000000000000000000000000000001);
    bytes4 internal constant SELECTOR = bytes4(0x12345678);
    uint64 internal constant MAX_GAS = 200_000;
    uint256 internal constant MAX_FEE = 10 gwei;
    uint256 internal constant BUDGET = 0.01 ether;

    function setUp() public {
        authorizer = vm.addr(AUTHORIZER_PK);
        registry = new MockSponsorRegistry();
        sponsor = new VoucherQuotaSponsor(address(registry), address(this), authorizer, MAX_GAS, MAX_FEE);
        sponsor.setTargetSelector(TARGET, SELECTOR, true);
        sponsor.grantBudget(ALICE, BUDGET);
    }

    function _data() internal pure returns (bytes memory) {
        return abi.encodeWithSelector(SELECTOR, uint256(1));
    }

    function _ctx(uint64 gasLimit, uint256 maxFee, bytes memory payerData)
        internal
        view
        returns (ISponsor.PaymentContext memory)
    {
        ISponsor.Call[] memory calls = new ISponsor.Call[](1);
        calls[0] = ISponsor.Call({to: TARGET, value: 0, data: _data()});
        return ISponsor.PaymentContext({
            chainId: block.chainid,
            sender: ALICE,
            nonce: 0,
            gasLimit: gasLimit,
            maxFeePerGas: maxFee,
            effectivePriorityFeePerGas: 0,
            calls: calls,
            payerData: payerData
        });
    }

    function test_Constructor_RevertsOnZeroAddresses() public {
        vm.expectRevert(VoucherQuotaSponsor.ZeroAddress.selector);
        new VoucherQuotaSponsor(address(0), address(this), authorizer, MAX_GAS, MAX_FEE);

        vm.expectRevert(VoucherQuotaSponsor.ZeroAddress.selector);
        new VoucherQuotaSponsor(address(registry), address(0), authorizer, MAX_GAS, MAX_FEE);

        vm.expectRevert(VoucherQuotaSponsor.ZeroAddress.selector);
        new VoucherQuotaSponsor(address(registry), address(this), address(0), MAX_GAS, MAX_FEE);
    }

    function test_Constructor_RevertsOnZeroLimits() public {
        vm.expectRevert(VoucherQuotaSponsor.InvalidConfig.selector);
        new VoucherQuotaSponsor(address(registry), address(this), authorizer, 0, MAX_FEE);

        vm.expectRevert(VoucherQuotaSponsor.InvalidConfig.selector);
        new VoucherQuotaSponsor(address(registry), address(this), authorizer, MAX_GAS, 0);
    }

    function test_SetTargetSelector_RevertsOnZeroInputs() public {
        vm.expectRevert(VoucherQuotaSponsor.InvalidConfig.selector);
        sponsor.setTargetSelector(address(0), SELECTOR, true);

        vm.expectRevert(VoucherQuotaSponsor.InvalidConfig.selector);
        sponsor.setTargetSelector(TARGET, bytes4(0), true);
    }

    function test_SetLimits_RevertsOnZero() public {
        vm.expectRevert(VoucherQuotaSponsor.InvalidConfig.selector);
        sponsor.setLimits(0, MAX_FEE);

        vm.expectRevert(VoucherQuotaSponsor.InvalidConfig.selector);
        sponsor.setLimits(MAX_GAS, 0);
    }

    function test_SetAuthorizerAndOperator_RevertOnZero() public {
        vm.expectRevert(VoucherQuotaSponsor.ZeroAddress.selector);
        sponsor.setAuthorizer(address(0));

        vm.expectRevert(VoucherQuotaSponsor.ZeroAddress.selector);
        sponsor.setOperator(address(0));
    }

    function test_BudgetFunctions_RevertOnZeroAddress() public {
        vm.expectRevert(VoucherQuotaSponsor.ZeroAddress.selector);
        sponsor.grantBudget(address(0), 1 ether);

        vm.expectRevert(VoucherQuotaSponsor.ZeroAddress.selector);
        sponsor.topUp(keccak256("b"), address(0), 1 ether);

        vm.expectRevert(VoucherQuotaSponsor.ZeroAddress.selector);
        sponsor.revokeBudget(address(0));
    }

    function test_TopUp_ZeroReverts() public {
        vm.expectRevert(VoucherQuotaSponsor.InvalidConfig.selector);
        sponsor.topUp(keccak256("zero"), ALICE, 0);
    }

    function test_Sweep_RevertsOnZeroAndRejectingReceiver() public {
        vm.expectRevert(VoucherQuotaSponsor.ZeroAddress.selector);
        sponsor.sweep(payable(address(0)));

        RejectingReceiver rejecting = new RejectingReceiver();
        vm.deal(address(sponsor), 1 ether);
        vm.expectRevert(VoucherQuotaSponsor.TransferFailed.selector);
        sponsor.sweep(payable(address(rejecting)));
        assertEq(address(sponsor).balance, 1 ether);
    }

    /// @notice An extreme owner fee cap makes the reservation overflow. willPay returns false
    /// instead of reverting.
    function test_WillPay_OverflowGuardReturnsFalse() public {
        sponsor.setVoucherRequired(false);
        sponsor.setLimits(MAX_GAS, type(uint256).max);
        ISponsor.PaymentContext memory ctx = _ctx(100_000, type(uint256).max, "");

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
        assertEq(sponsor.remainingBudgetWei(ALICE), BUDGET);
    }

    function test_Voucher_ZeroSignerDeclined() public {
        bytes32 callDataHash = keccak256(_data());
        bytes memory payerData = abi.encodePacked(
            ALICE, TARGET, SELECTOR, MAX_GAS, MAX_FEE, uint256(1), callDataHash, bytes32(0), bytes32(0), uint8(27)
        );
        ISponsor.PaymentContext memory ctx = _ctx(100_000, MAX_FEE, payerData);

        vm.prank(ALICE);
        assertFalse(sponsor.willPay(ctx));
        assertEq(sponsor.remainingBudgetWei(ALICE), BUDGET);
        assertFalse(sponsor.voucherUsed(ALICE, 1));
    }

    function test_RequestVaultExit_WithNothingLockedReverts() public {
        vm.expectRevert(bytes("full amount only"));
        sponsor.requestVaultExit();
    }
}
