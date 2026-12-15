// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {VoucherQuotaSponsor} from "../src/VoucherQuotaSponsor.sol";
import {ISponsor} from "../src/interfaces/ISponsor.sol";
import {MockSponsorRegistry} from "./mocks/MockSponsorRegistry.sol";

/// @notice Stateful handler: drives willPay and the admin state transitions (topUp, revoke,
/// setLimits, pause) with random inputs while tracking a ghost budget per sender.
contract InvariantHandler is Test {
    VoucherQuotaSponsor public immutable sponsor;
    address public immutable target;
    address public immutable authorizer;
    address public immutable owner;
    bytes4 public constant SELECTOR = bytes4(0x12345678);
    uint256 internal constant AUTHORIZER_PK = 0xA11CE;
    uint64 internal constant VOUCHER_MAX_GAS = 200_000;
    uint256 internal constant VOUCHER_MAX_FEE = 10 gwei;

    address[] public senders;
    mapping(address => uint256) public reservedTotal;
    mapping(address => uint256) public ghostBudget;
    mapping(address => mapping(uint256 => bool)) public usedNonce;
    mapping(bytes32 => bool) public batchApplied;
    uint256 public approvals;
    uint256 public declines;
    uint256 public reverts;
    uint256 public topUps;
    uint256 public revokes;

    constructor(
        VoucherQuotaSponsor sponsor_,
        address target_,
        address authorizer_,
        address owner_,
        address[] memory senders_,
        uint256 initialBudget
    ) {
        sponsor = sponsor_;
        target = target_;
        authorizer = authorizer_;
        owner = owner_;
        for (uint256 i = 0; i < senders_.length; i++) {
            senders.push(senders_[i]);
            ghostBudget[senders_[i]] = initialBudget;
        }
    }

    function senderCount() external view returns (uint256) {
        return senders.length;
    }

    function isUsed(address sender, uint256 nonce) external view returns (bool) {
        return usedNonce[sender][nonce];
    }

    function _buildContext(address sender, uint64 gasLimit, uint256 maxFee, uint256 nonce, bytes memory data)
        internal
        view
        returns (ISponsor.PaymentContext memory ctx)
    {
        bytes32 callDataHash = keccak256(data);
        bytes32 structHash = keccak256(
            abi.encode(
                sponsor.VOUCHER_TYPEHASH(),
                sender,
                target,
                SELECTOR,
                VOUCHER_MAX_GAS,
                VOUCHER_MAX_FEE,
                nonce,
                callDataHash
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", sponsor.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(AUTHORIZER_PK, digest);
        bytes memory payerData =
            abi.encodePacked(sender, target, SELECTOR, VOUCHER_MAX_GAS, VOUCHER_MAX_FEE, nonce, callDataHash, r, s, v);
        ISponsor.Call[] memory calls = new ISponsor.Call[](1);
        calls[0] = ISponsor.Call({to: target, value: 0, data: data});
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

    function willPay(uint256 senderSeed, uint64 gasLimitSeed, uint256 maxFeeSeed, uint256 nonceSeed, uint256 arg)
        external
    {
        address sender = senders[senderSeed % senders.length];
        uint64 gasLimit = uint64(bound(gasLimitSeed, 0, 250_000));
        uint256 maxFee = bound(maxFeeSeed, 0, 12 gwei);
        uint256 nonce = bound(nonceSeed, 0, 7);
        bytes memory data = abi.encodeWithSelector(SELECTOR, arg);
        ISponsor.PaymentContext memory ctx = _buildContext(sender, gasLimit, maxFee, nonce, data);

        vm.prank(sender);
        try sponsor.willPay(ctx) returns (bool ok) {
            if (ok) {
                approvals++;
                reservedTotal[sender] += uint256(gasLimit) * maxFee;
                usedNonce[sender][nonce] = true;
            } else {
                declines++;
            }
        } catch {
            reverts++;
        }
    }

    /// @notice Operator adds budget once per batch id (idempotent, like the contract).
    function adminTopUp(uint256 batchSeed, uint256 senderSeed, uint256 amountSeed) external {
        address sender = senders[senderSeed % senders.length];
        uint256 add = bound(amountSeed, 0, 0.01 ether);
        bytes32 batchId = keccak256(abi.encode(batchSeed));
        vm.prank(owner);
        sponsor.topUp(batchId, sender, add);
        if (!batchApplied[batchId]) {
            batchApplied[batchId] = true;
            ghostBudget[sender] += add;
        }
        topUps++;
    }

    /// @notice Operator revokes a sender's remaining budget (remaining -> 0).
    function adminRevoke(uint256 senderSeed) external {
        address sender = senders[senderSeed % senders.length];
        vm.prank(owner);
        sponsor.revokeBudget(sender);
        ghostBudget[sender] = 0;
        reservedTotal[sender] = 0;
        revokes++;
    }

    /// @notice Owner changes the policy caps (non-zero, bounded).
    function adminSetLimits(uint64 gasSeed, uint256 feeSeed) external {
        uint64 maxGas = uint64(bound(gasSeed, 1, 250_000));
        uint256 maxFee = bound(feeSeed, 1, 12 gwei);
        vm.prank(owner);
        sponsor.setLimits(maxGas, maxFee);
    }

    /// @notice Owner toggles pause (only affects whether willPay approves; no budget movement).
    function adminPause(uint256 seed) external {
        bool paused = seed % 2 == 0;
        vm.prank(owner);
        sponsor.setPaused(paused);
    }
}

contract VoucherQuotaSponsorInvariantTest is Test {
    VoucherQuotaSponsor internal sponsor;
    MockSponsorRegistry internal registry;
    InvariantHandler internal handler;

    address internal constant TARGET = address(0x1000000000000000000000000000000000000001);
    address internal constant ALICE = address(0xA11);
    address internal constant BOB = address(0xB0B);
    uint256 internal constant INITIAL = 0.01 ether;

    function setUp() public {
        registry = new MockSponsorRegistry();
        address authorizer = vm.addr(0xA11CE);
        sponsor = new VoucherQuotaSponsor(address(registry), address(this), authorizer, 200_000, 10 gwei);
        sponsor.setTargetSelector(TARGET, bytes4(0x12345678), true);
        sponsor.grantBudget(ALICE, INITIAL);
        sponsor.grantBudget(BOB, INITIAL);

        address[] memory senders = new address[](2);
        senders[0] = ALICE;
        senders[1] = BOB;
        handler = new InvariantHandler(sponsor, TARGET, authorizer, address(this), senders, INITIAL);
        targetContract(address(handler));
    }

    /// @notice remaining + ghost-reserved always equals the ghost budget, across willPay,
    /// topUp (including idempotent replays), revoke, limit changes and pause toggles.
    function invariant_BudgetAccountingMatchesGhost() public view {
        for (uint256 i = 0; i < handler.senderCount(); i++) {
            address s = handler.senders(i);
            assertEq(sponsor.remainingBudgetWei(s) + handler.reservedTotal(s), handler.ghostBudget(s));
        }
    }

    /// @notice A voucher nonce recorded as consumed by the handler is marked used on-chain.
    function invariant_UsedNoncesAreMarkedOnChain() public view {
        for (uint256 i = 0; i < handler.senderCount(); i++) {
            address s = handler.senders(i);
            for (uint256 n = 0; n <= 7; n++) {
                if (handler.isUsed(s, n)) {
                    assertTrue(sponsor.voucherUsed(s, n));
                }
            }
        }
    }

    /// @notice willPay never reverts for arbitrary contexts, including malformed/out-of-cap inputs.
    function invariant_WillPayNeverReverts() public view {
        assertEq(handler.reverts(), 0);
    }

    /// @notice Deterministic liveness check: the handler really reaches both branches.
    function test_HandlerExercisesBothBranches() public {
        handler.willPay(0, 100_000, 10 gwei, 1, 42); // ALICE, within caps -> approved
        handler.willPay(0, 0, 10 gwei, 2, 42); // gasLimit 0 -> declined
        assertGt(handler.approvals(), 0, "no approved call generated");
        assertGt(handler.declines(), 0, "no declined call generated");
    }
}
