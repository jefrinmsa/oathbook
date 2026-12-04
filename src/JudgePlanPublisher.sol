// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface IJudgePlanResolver {
    function setText(bytes calldata name, string calldata key, string calldata value) external;
}

/// @notice Restricts an ENS resolver text-role grant to one judge and one name.
contract JudgePlanPublisher {
    error Unauthorized();
    error InvalidConfiguration();

    IJudgePlanResolver public immutable resolver;
    address public immutable judge;
    bytes public dnsName;

    constructor(IJudgePlanResolver resolver_, address judge_, bytes memory dnsName_) {
        if (address(resolver_).code.length == 0 || judge_ == address(0) || dnsName_.length == 0) {
            revert InvalidConfiguration();
        }
        resolver = resolver_;
        judge = judge_;
        dnsName = dnsName_;
    }

    function publish(string calldata plan) external {
        if (msg.sender != judge) revert Unauthorized();
        resolver.setText(dnsName, "oath.plan", plan);
    }
}
