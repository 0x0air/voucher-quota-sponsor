// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.20;

import {ISponsorRegistry} from "../../src/interfaces/ISponsor.sol";

/// @notice Minimal SponsorRegistry mirror for local tests.
contract MockSponsorRegistry is ISponsorRegistry {
    mapping(address => uint256) private _locked;
    mapping(address => uint256) private _maxGasPrice;
    mapping(address => uint256) private _withdrawAmount;
    mapping(address => uint256) private _withdrawReady;
    uint256 private _delay = 256;

    function lock() external payable {
        _locked[msg.sender] += msg.value;
    }

    function lockFor(address sponsor) external payable {
        require(sponsor != address(0), "zero sponsor");
        _locked[sponsor] += msg.value;
    }

    function lockedBalanceOf(address sponsor) external view returns (uint256) {
        return _locked[sponsor];
    }

    function setMaxGasPrice(uint256 maxGasPrice) external {
        _maxGasPrice[msg.sender] = maxGasPrice;
    }

    function maxGasPriceOf(address sponsor) external view returns (uint256) {
        return _maxGasPrice[sponsor];
    }

    function withdraw(uint256 amount) external {
        require(amount > 0 && amount == _locked[msg.sender], "full amount only");
        _locked[msg.sender] = 0;
        _withdrawAmount[msg.sender] = amount;
        _withdrawReady[msg.sender] = block.number + _delay;
    }

    function claim() external {
        require(_withdrawAmount[msg.sender] > 0, "no withdrawal");
        require(block.number >= _withdrawReady[msg.sender], "not ready");
        uint256 amount = _withdrawAmount[msg.sender];
        _withdrawAmount[msg.sender] = 0;
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "transfer failed");
    }

    function withdrawalOf(address sponsor) external view returns (uint256 amount, uint256 readyBlock) {
        return (_withdrawAmount[sponsor], _withdrawReady[sponsor]);
    }

    function getWithdrawDelayBlocks() external view returns (uint256) {
        return _delay;
    }
}
