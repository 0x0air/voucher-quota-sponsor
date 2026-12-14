// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.20;

import {ISponsor, ISponsorRegistry} from "./interfaces/ISponsor.sol";

/// @title VoucherQuotaSponsor
/// @notice Reusable Track 1 sponsor policy for Pharos Atlantic native sponsored transactions (type 0x53).
///
/// Policy enforced by `willPay(PaymentContext)`:
///   1. `ctx.sender == msg.sender` — only the real sender can describe itself (direct callers included).
///   2. Exactly one call, `value == 0`, target + 4-byte selector allowlisted.
///   3. `gasLimit` and `maxFeePerGas` capped.
///   4. Per-sender budget reserved as `gasLimit * maxFeePerGas` (no shared global counter).
///   5. Optional EIP-712 voucher in `payerData`, bound to sender / target / selector / caps / nonce
///      and `keccak256(callData)` (exact-calldata authorization), signed by `authorizer`; a nonce is
///      single-use per sender.
///
/// Parallel-execution safety:
///   Every storage write in `willPay` is keyed by `msg.sender`:
///     - `remainingBudgetWei[msg.sender]`
///     - `voucherUsed[msg.sender][voucherNonce]`
///   No shared slot is written on the sponsorship path, so transactions from different senders
///   do not conflict in Pharos' parallel scheduler. Configuration is read-only during `willPay`.
///
/// Determinism:
///   `willPay` reads no `block.timestamp`, `block.number` or `blockhash` and makes no external calls
///   (only the `ecrecover` precompile). Every node reaches the same decision.
contract VoucherQuotaSponsor is ISponsor {
    // ---------------------------------------------------------------------
    // EIP-712 voucher
    // ---------------------------------------------------------------------

    bytes32 public constant VOUCHER_TYPEHASH = keccak256(
        "Voucher(address sender,address target,bytes4 selector,uint64 maxGasLimit,uint256 maxFeePerGas,uint256 nonce,bytes32 callDataHash)"
    );

    /// @notice EIP-712 domain separator, cached at deployment for this chain and contract.
    bytes32 public immutable DOMAIN_SEPARATOR;

    /// @notice payerData layout (fixed 213 bytes, big-endian, no ABI padding):
    ///   [0:20]    address sender
    ///   [20:40]   address target
    ///   [40:44]   bytes4  selector
    ///   [44:52]   uint64  maxGasLimit
    ///   [52:84]   uint256 maxFeePerGas
    ///   [84:116]  uint256 nonce
    ///   [116:148] bytes32 callDataHash = keccak256(callData)
    ///   [148:180] bytes32 r
    ///   [180:212] bytes32 s
    ///   [212:213] uint8   v (27 or 28)
    uint256 public constant VOUCHER_DATA_LENGTH = 213;

    /// @dev EIP-2 low-s upper bound: reject malleable signatures.
    uint256 private constant LOW_S_MAX = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    // ---------------------------------------------------------------------
    // Configuration
    // ---------------------------------------------------------------------

    ISponsorRegistry public immutable registry;

    address public owner;
    address public operator;
    address public authorizer;

    bool public paused;
    bool public voucherRequired;

    uint64 public maxGasLimitPerTx;
    uint256 public maxFeePerGasCap;

    /// @notice target => selector => allowed.
    mapping(address => mapping(bytes4 => bool)) public allowedSelectorFor;

    /// @notice sender => budget left, in wei of upfront reservation (`gasLimit * maxFeePerGas`).
    mapping(address => uint256) public remainingBudgetWei;

    /// @notice sender => true once the initial budget has been granted (grants never repeat).
    mapping(address => bool) public granted;

    /// @notice sender => voucher nonce => consumed.
    mapping(address => mapping(uint256 => bool)) public voucherUsed;

    /// @notice operator top-up batch id => applied (idempotent retries).
    mapping(bytes32 => bool) public topUpApplied;

    // ---------------------------------------------------------------------
    // Events / errors
    // ---------------------------------------------------------------------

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
    event BudgetGranted(address indexed account, uint256 amountWei);
    event BudgetToppedUp(bytes32 indexed batchId, address indexed account, uint256 addedWei, uint256 remainingWei);
    event BudgetRevoked(address indexed account, uint256 forfeitedWei);
    event TargetSelectorSet(address indexed target, bytes4 indexed selector, bool allowed);
    event LimitsSet(uint64 maxGasLimitPerTx, uint256 maxFeePerGasCap);
    event VoucherRequiredSet(bool required);
    event AuthorizerSet(address indexed authorizer);
    event OperatorSet(address indexed operator);
    event PausedSet(bool paused);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error NotOwner();
    error NotOperator();
    error ZeroAddress();
    error InvalidConfig();
    error TransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyOperator() {
        if (msg.sender != operator && msg.sender != owner) revert NotOperator();
        _;
    }

    constructor(
        address registry_,
        address owner_,
        address authorizer_,
        uint64 maxGasLimitPerTx_,
        uint256 maxFeePerGasCap_
    ) {
        if (registry_ == address(0) || owner_ == address(0) || authorizer_ == address(0)) {
            revert ZeroAddress();
        }
        if (maxGasLimitPerTx_ == 0 || maxFeePerGasCap_ == 0) revert InvalidConfig();

        registry = ISponsorRegistry(registry_);
        owner = owner_;
        operator = owner_;
        authorizer = authorizer_;
        maxGasLimitPerTx = maxGasLimitPerTx_;
        maxFeePerGasCap = maxFeePerGasCap_;
        voucherRequired = true;

        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("VoucherQuotaSponsor"),
                keccak256("1"),
                block.chainid,
                address(this)
            )
        );

        emit OwnershipTransferred(address(0), owner_);
        emit OperatorSet(owner_);
        emit AuthorizerSet(authorizer_);
        emit LimitsSet(maxGasLimitPerTx_, maxFeePerGasCap_);
        emit VoucherRequiredSet(true);
    }

    // ---------------------------------------------------------------------
    // Sponsorship
    // ---------------------------------------------------------------------

    /// @inheritdoc ISponsor
    function willPay(PaymentContext calldata ctx) external override returns (bool) {
        // Trust only msg.sender. During sponsorship the node calls as the recovered sender;
        // a direct caller can therefore only ever describe itself.
        if (ctx.sender != msg.sender) return false;
        if (paused) return false;
        if (ctx.chainId != block.chainid) return false;
        if (ctx.calls.length != 1) return false;

        Call calldata c = ctx.calls[0];
        if (c.value != 0) return false;

        bytes calldata callData = c.data;
        if (callData.length < 4) return false;
        bytes4 selector;
        assembly {
            selector := calldataload(callData.offset)
        }
        if (!allowedSelectorFor[c.to][selector]) return false;
        if (ctx.gasLimit == 0 || ctx.gasLimit > maxGasLimitPerTx) return false;
        if (ctx.maxFeePerGas > maxFeePerGasCap) return false;
        if (ctx.effectivePriorityFeePerGas > ctx.maxFeePerGas) return false;
        // Defensive: reject contexts whose upfront reservation would overflow. Only reachable if an
        // owner configured an extreme maxFeePerGasCap; keeps willPay a clean false instead of a revert.
        if (ctx.maxFeePerGas > type(uint256).max / ctx.gasLimit) return false;

        uint256 voucherNonce = 0;
        bool voucherChecked = false;
        if (voucherRequired) {
            (bool ok, ParsedVoucher memory v) = _verifyVoucher(ctx.payerData);
            if (!ok) return false;
            if (v.signer != authorizer) return false;
            if (v.sender != ctx.sender || v.target != c.to || v.selector != selector) return false;
            if (keccak256(callData) != v.callDataHash) return false;
            if (ctx.gasLimit > v.maxGasLimit || ctx.maxFeePerGas > v.maxFeePerGas) return false;
            if (voucherUsed[msg.sender][v.nonce]) return false;
            voucherNonce = v.nonce;
            voucherChecked = true;
        }

        uint256 reserveWei = uint256(ctx.gasLimit) * ctx.maxFeePerGas;
        uint256 available = remainingBudgetWei[msg.sender];
        if (available < reserveWei) return false;

        // All writes below are per-sender; a false return earlier has written nothing.
        uint256 remaining = available - reserveWei;
        remainingBudgetWei[msg.sender] = remaining;
        if (voucherChecked) voucherUsed[msg.sender][voucherNonce] = true;

        emit Sponsored(msg.sender, c.to, selector, ctx.nonce, reserveWei, remaining, voucherNonce, voucherChecked);
        return true;
    }

    // ---------------------------------------------------------------------
    // Voucher verification
    // ---------------------------------------------------------------------

    struct ParsedVoucher {
        address sender;
        address target;
        bytes4 selector;
        uint64 maxGasLimit;
        uint256 maxFeePerGas;
        uint256 nonce;
        bytes32 callDataHash;
        address signer;
    }

    /// @dev Parses the fixed 213-byte payerData and verifies the EIP-712 signature.
    ///      Returns ok=false (never reverts) on any malformed input, so `willPay` declines cleanly.
    function _verifyVoucher(bytes calldata data) internal view returns (bool ok, ParsedVoucher memory v) {
        if (data.length != VOUCHER_DATA_LENGTH) return (false, v);

        address vSender;
        address vTarget;
        bytes4 vSelector;
        uint64 vMaxGas;
        uint256 vMaxFee;
        uint256 vNonce;
        bytes32 vCallDataHash;
        bytes32 r;
        bytes32 s;
        uint8 sigV;

        assembly {
            let base := data.offset
            vSender := shr(96, calldataload(base))
            vTarget := shr(96, calldataload(add(base, 20)))
            vSelector := calldataload(add(base, 40))
            vMaxGas := shr(192, calldataload(add(base, 44)))
            vMaxFee := calldataload(add(base, 52))
            vNonce := calldataload(add(base, 84))
            vCallDataHash := calldataload(add(base, 116))
            r := calldataload(add(base, 148))
            s := calldataload(add(base, 180))
            sigV := byte(0, calldataload(add(base, 212)))
        }

        if (sigV != 27 && sigV != 28) return (false, v);
        if (uint256(s) > LOW_S_MAX) return (false, v);

        bytes32 structHash = keccak256(
            abi.encode(VOUCHER_TYPEHASH, vSender, vTarget, vSelector, vMaxGas, vMaxFee, vNonce, vCallDataHash)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash));
        address signer = ecrecover(digest, sigV, r, s);
        if (signer == address(0)) return (false, v);

        v = ParsedVoucher({
            sender: vSender,
            target: vTarget,
            selector: vSelector,
            maxGasLimit: vMaxGas,
            maxFeePerGas: vMaxFee,
            nonce: vNonce,
            callDataHash: vCallDataHash,
            signer: signer
        });
        ok = true;
    }

    // ---------------------------------------------------------------------
    // Policy administration (owner / operator)
    // ---------------------------------------------------------------------

    function setTargetSelector(address target, bytes4 selector, bool allowed) external onlyOwner {
        if (target == address(0) || selector == bytes4(0)) revert InvalidConfig();
        allowedSelectorFor[target][selector] = allowed;
        emit TargetSelectorSet(target, selector, allowed);
    }

    function setLimits(uint64 maxGasLimitPerTx_, uint256 maxFeePerGasCap_) external onlyOwner {
        if (maxGasLimitPerTx_ == 0 || maxFeePerGasCap_ == 0) revert InvalidConfig();
        maxGasLimitPerTx = maxGasLimitPerTx_;
        maxFeePerGasCap = maxFeePerGasCap_;
        emit LimitsSet(maxGasLimitPerTx_, maxFeePerGasCap_);
    }

    function setVoucherRequired(bool required) external onlyOwner {
        voucherRequired = required;
        emit VoucherRequiredSet(required);
    }

    function setAuthorizer(address authorizer_) external onlyOwner {
        if (authorizer_ == address(0)) revert ZeroAddress();
        authorizer = authorizer_;
        emit AuthorizerSet(authorizer_);
    }

    function setOperator(address operator_) external onlyOwner {
        if (operator_ == address(0)) revert ZeroAddress();
        operator = operator_;
        emit OperatorSet(operator_);
    }

    function setPaused(bool paused_) external {
        if (paused_) {
            if (msg.sender != operator && msg.sender != owner) revert NotOperator();
        } else if (msg.sender != owner) {
            revert NotOwner();
        }
        paused = paused_;
        emit PausedSet(paused_);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        address oldOwner = owner;
        // When operator is still the default (the owner), move it with ownership so the old owner
        // does not keep grant/topUp/pause powers after handing over.
        bool moveOperator = operator == oldOwner;
        owner = newOwner;
        if (moveOperator) {
            operator = newOwner;
            emit OperatorSet(newOwner);
        }
        emit OwnershipTransferred(oldOwner, newOwner);
    }

    // ---------------------------------------------------------------------
    // Budgets (operator)
    // ---------------------------------------------------------------------

    /// @notice Grants the initial budget once per account. Retries never restore spent quota.
    function grantBudget(address account, uint256 amountWei) external onlyOperator {
        if (account == address(0)) revert ZeroAddress();
        if (amountWei == 0) revert InvalidConfig();
        if (granted[account]) return;
        granted[account] = true;
        remainingBudgetWei[account] = amountWei;
        emit BudgetGranted(account, amountWei);
    }

    /// @notice Adds budget once per batch id (idempotent).
    function topUp(bytes32 batchId, address account, uint256 addWei) external onlyOperator {
        if (account == address(0)) revert ZeroAddress();
        if (topUpApplied[batchId]) return;
        topUpApplied[batchId] = true;
        granted[account] = true;
        uint256 remaining = remainingBudgetWei[account] + addWei;
        remainingBudgetWei[account] = remaining;
        emit BudgetToppedUp(batchId, account, addWei, remaining);
    }

    function revokeBudget(address account) external onlyOperator {
        if (account == address(0)) revert ZeroAddress();
        uint256 forfeited = remainingBudgetWei[account];
        granted[account] = true;
        remainingBudgetWei[account] = 0;
        emit BudgetRevoked(account, forfeited);
    }

    // ---------------------------------------------------------------------
    // SponsorRegistry funding helpers (owner)
    // ---------------------------------------------------------------------

    /// @notice Sets this sponsor's gas-price cap in SponsorRegistry. Raising it raises the water level.
    function setVaultMaxGasPrice(uint256 priceWei) external onlyOwner {
        registry.setMaxGasPrice(priceWei);
    }

    /// @notice Locks `msg.value` in SponsorRegistry for this sponsor contract.
    function fundAndLock() external payable onlyOwner {
        registry.lockFor{value: msg.value}(address(this));
    }

    /// @notice Starts a full exit from SponsorRegistry. Sponsorship stops while the exit is pending.
    function requestVaultExit() external onlyOwner {
        registry.withdraw(registry.lockedBalanceOf(address(this)));
    }

    /// @notice Claims an exit after the registry delay and forwards the proceeds to the owner.
    function claimVaultExit() external onlyOwner {
        registry.claim();
        _sweep(payable(owner));
    }

    function sweep(address payable to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        _sweep(to);
    }

    function _sweep(address payable to) internal {
        (bool ok,) = to.call{value: address(this).balance}("");
        if (!ok) revert TransferFailed();
    }

    /// @dev Accepts native funds returned by SponsorRegistry.claim().
    receive() external payable {}
}
