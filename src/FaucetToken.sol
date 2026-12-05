// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Sepolia test token with a public faucet. Worthless by design.
/// @dev Anyone may claim `faucetAmount` for any address once per `cooldown`, so judges, agents and bots can
///      top up without asking the team. The deployer may mint pool liquidity.
contract FaucetToken is ERC20 {
    error Unauthorized();
    error CoolingDown(uint256 availableAt);

    address public immutable minter;
    uint256 public immutable faucetAmount;
    uint256 public constant COOLDOWN = 12 hours;
    mapping(address => uint256) public lastClaim;

    constructor(string memory name_, string memory symbol, uint256 amount) ERC20(name_, symbol) {
        minter = msg.sender;
        faucetAmount = amount;
    }

    function mint(address to, uint256 amount) external {
        if (msg.sender != minter) revert Unauthorized();
        _mint(to, amount);
    }

    function faucet(address to) external {
        uint256 availableAt = lastClaim[to] + COOLDOWN;
        if (lastClaim[to] != 0 && block.timestamp < availableAt) revert CoolingDown(availableAt);
        lastClaim[to] = block.timestamp;
        _mint(to, faucetAmount);
    }
}
